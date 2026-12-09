import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { summarizeReceivables } from "../dist/modules/analytics/receivables-summary.js";
import { canTransition } from "../dist/modules/disputes/disputes.service.js";
import { validateSelections, DisputeAssistant } from "../dist/modules/disputes/dispute-assistant.js";
import { createIdentity } from "../dist/modules/identity/auth.js";
import { dateInIndia } from "../dist/modules/action-center/action-policy.js";
import { datePlusDays } from "../dist/modules/invoices/invoice-input.js";
import { addApprovalMember, approvalAccount, approvalApi, approvalOrigin, removeApprovalAccount } from "./approval-fixture.mjs";

const today = () => dateInIndia();
const pdf = Buffer.from("%PDF-1.4\n% synthetic supporting document\n%%EOF\n");

test("active partial disputes cap exposure and preserve the undisputed forecast", () => {
  const invoice = { id: "i", number: "D-1", customer: "Synthetic", dueDate: "2026-12-07",
    balancePaise: 5001n, disputed: true, disputedPaise: 2000n };
  const report = summarizeReceivables([invoice], "2026-12-08");
  assert.equal(report.totals.disputed.amountPaise, "2000");
  assert.equal(report.forecast.windows[0].amountPaise, "3001");
  assert.equal(summarizeReceivables([{ ...invoice, balancePaise: 1n }], "2026-12-08").totals.disputed.amountPaise, "1");
  assert.equal(canTransition("in_review", "awaiting_customer"), true);
  assert.equal(canTransition("awaiting_customer", "negotiation"), true);
  assert.equal(canTransition("resolved", "closed"), true);
  assert.equal(canTransition("closed", "open"), false);
});

async function fixture(run) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const actors = [];
  const organizations = [];
  try {
    for (const name of ["Dispute Owner", "Case Analyst", "Peer Viewer", "Other Organization"]) actors.push(await approvalAccount(name));
    const [owner, analyst, peer, other] = actors;
    const api = (path, status = 200, body, actor = owner, key = undefined) => approvalApi(path, status, { body, cookie: actor.cookie, key });
    for (const actor of [owner, other]) organizations.push(await api("/api/auth/organization/create", 200,
      { slug: "dispute-" + randomUUID(), name: "Synthetic Dispute Team" }, actor));
    const [org, foreign] = organizations;
    await addApprovalMember(pool, org.id, analyst, "member");
    await addApprovalMember(pool, org.id, peer, "member");
    const prefix = "/api/v1/orgs/" + org.id;
    const path = prefix + "/disputes";
    const customer = await api(prefix + "/customers", 201, { name: "Synthetic Dispute Customer", email: "dispute@example.test" });
    const issue = async (suffix = "PART") => {
      const draft = await api(prefix + "/invoices", 201, { customerId: customer.id, number: "DIS-" + suffix,
        dueDate: datePlusDays(today(), -5), items: [{ description: "Synthetic delivery", quantity: 1, unitPricePaise: "100000" }] });
      return api(prefix + "/invoices/" + draft.id + "/issue", 200, {});
    };
    const upload = async (caseId, actor, expected, data = pdf, fileName = "../evidence.pdf") => {
      const form = new FormData();
      form.set("file", new Blob([data], { type: "application/pdf" }), fileName);
      form.set("kind", "delivery");
      form.set("summary", "Synthetic delivery proof reviewed by the analyst.");
      const response = await fetch(new URL(path + "/" + caseId + "/evidence", approvalOrigin), {
        method: "POST", headers: { Origin: approvalOrigin, Cookie: actor.cookie }, body: form,
      });
      assert.equal(response.status, expected, await response.clone().text());
      return response.json();
    };
    await run({ pool, org, foreign, owner, analyst, peer, other, api, path, prefix, issue, upload, customer });
  } finally {
    try {
      const ids = organizations.map(({ id }) => id);
      for (const table of ["workflows", "action_tasks", "approval_requests", "audit_events", "reminder_delivery_attempts", "reminder_deliveries",
        "reminder_approvals", "reminder_draft_history", "reminder_drafts", "collection_runs", "dispute_history", "disputes",
        "payment_actions", "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id=any($1)", [ids]);
      }
      await pool.query("delete from payflow.organizations where id=any($1)", [ids]);
      for (const actor of actors) await removeApprovalAccount(pool, actor);
    } finally { await pool.end(); }
  }
}

test("tenant and assignee boundaries protect evidence, activity, and correspondence approval", () => fixture(async ({
  path, prefix, foreign, api, issue, upload, owner, analyst, peer, other,
}) => {
  const invoice = await issue();
  await api(path, 409, { invoiceId: invoice.id, reason: "Overstated", amountPaise: "100001" });
  await api(path, 403, { invoiceId: invoice.id, reason: "Member creation" }, analyst);
  const opened = await api(path, 201, { invoiceId: invoice.id, reason: "Short delivery", category: "delivery",
    priority: "urgent", amountPaise: "40000", assignee: analyst.id });
  const url = path + "/" + opened.id;
  await api(url, 403, undefined, other);
  await api("/api/v1/orgs/" + foreign.id + "/disputes/" + opened.id, 404, undefined, other);
  await api(path, 409, { invoiceId: invoice.id, reason: "Duplicate active case" });
  await upload(opened.id, analyst, 400, Buffer.from("<html>not evidence</html>"));
  await upload(opened.id, peer, 403);
  const evidence = await upload(opened.id, analyst, 201);
  assert.equal((await upload(opened.id, analyst, 201)).id, evidence.id);
  assert.equal(evidence.name, "evidence.pdf");
  const evidenceUrl = url + "/evidence/" + evidence.id;
  const download = (path, actor) => fetch(new URL(path, approvalOrigin), { headers: { Cookie: actor.cookie } });
  const file = await download(evidenceUrl, peer);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.match(file.headers.get("content-disposition"), /^attachment; /);
  assert.equal(file.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  assert.equal((await download(evidenceUrl, other)).status, 403);
  const nextInvoice = await issue("OTHER");
  const another = await api(path, 201, { invoiceId: nextInvoice.id, reason: "Other case" });
  assert.equal((await download(path + "/" + another.id + "/evidence/" + evidence.id, owner)).status, 404);
  await api(url + "/activity", 403, { kind: "note", body: "Not the operator" }, peer);
  await api(url + "/activity", 201, { kind: "note", body: "Evidence reviewed internally." }, analyst);
  await api(url + "/activity", 201, { kind: "inbound", channel: "phone", body: "Buyer confirmed the issue remains open." }, analyst);
  const draft = await api(url + "/drafts", 201, { subject: "Delivery evidence follow-up",
    body: "Could you send the delivery confirmation so we can review the invoice together?", strategy: "request_evidence" }, analyst);
  await api(url + "/drafts/" + draft.id + "/approve", 403, { version: 1 }, analyst);
  await api(url + "/drafts/" + draft.id + "/approve", 200, { version: 1 });
  const active = await api(url);
  const approved = active.activity.items.find(({ id }) => id === draft.id);
  assert.equal(approved.approvalCurrent, true);
  assert.equal(approved.recipient, "dispute@example.test");
  await api(url + "/transition", 200, { status: "in_review", version: 1, note: "Evidence reviewed" });
  assert.equal((await api(url)).activity.items.find(({ id }) => id === draft.id).approvalCurrent, false);
  await api(url + "/drafts/" + draft.id + "/approve", 409, { version: 2 });
  const activity = (await api(url)).activity.items;
  assert.deepEqual(new Set(activity.map(({ kind }) => kind)), new Set(["note", "inbound", "draft"]));
  assert.equal((await api(prefix + "/invoices/" + invoice.id)).hasActiveDispute, true);
}));

test("every active stage holds reminders while partial exposure reaches reporting, forecasts, and authorized resolution", () => fixture(async ({
  path, prefix, org, pool, owner, analyst, api, issue, customer,
}) => {
  const invoice = await issue("LIFECYCLE");
  const run = randomUUID();
  const originalDraft = randomUUID();
  await pool.query(`insert into payflow.collection_runs
    (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,created_at)
    values ($1,$2,$3,$4,$5,now(),now()-interval '1 minute')`, [org.id, run, invoice.id, owner.id, randomUUID().repeat(2).slice(0, 64)]);
  await pool.query(`insert into payflow.reminder_drafts (organization_id,id,run_id,recipient,subject,body)
    values ($1,$2,$3,'dispute@example.test','Account reminder','Synthetic draft')`, [org.id, originalDraft, run]);
  const { approvalId } = await api(prefix + "/reminder-drafts/" + originalDraft + "/approve", 200, { revision: 1 });
  const opened = await api(path, 201, { invoiceId: invoice.id, reason: "Claim relates to part of the delivery",
    amountPaise: "40000", priority: "high", category: "delivery" });
  const url = path + "/" + opened.id;
  let version = 1;
  for (const status of ["in_review", "awaiting_customer", "negotiation", "escalated"]) {
    await api(url + "/transition", 200, { status, version: version++, note: "Synthetic review " + status });
    assert.equal((await api(prefix + "/invoices/" + invoice.id)).disputeStatus, status);
    await api(prefix + "/reminder-drafts/" + originalDraft + "/send", 409, { approvalId }, owner, randomUUID());
  }
  const dashboard = await api(path + "/dashboard");
  assert.equal(dashboard.metrics.active, 1);
  assert.equal(dashboard.metrics.disputedPaise, "40000");
  assert.equal(dashboard.metrics.highPriority, 1);
  const historical = await api(prefix + "/analytics/overview");
  assert.equal(historical.metrics.disputed.amountPaise, "40000");
  assert.equal(historical.forecast.windows[0].amountPaise, "60000");
  const cash = await api(prefix + "/cash-flow?days=7");
  assert.equal(cash.disputedPaise, "40000");
  assert.equal(cash.scenarios.expected.incomingPaise, "51000");
  assert.equal(cash.priorities.length, 0);
  assert.equal(cash.candidates.find(({ id }) => id === invoice.id).balancePaise, "60000");
  await api(prefix + "/cash-flow/expected-date", 200, { invoiceId: invoice.id, expectedOn: datePlusDays(today(), 2) });
  const actions = await api(prefix + "/action-center?category=unresolved_dispute");
  assert.equal(actions.items[0].amountPaise, "40000");
  await api(prefix + "/risk/customers/" + customer.id + "/assess", 200, {});
  const risk = await pool.query(`select a.result from payflow.risk_schedules s
    join payflow.risk_assessments a on a.organization_id=s.organization_id and a.customer_id=s.customer_id and a.id=s.latest_assessment_id
    where s.organization_id=$1 and s.customer_id=$2`, [org.id, customer.id]);
  assert.equal(risk.rows[0].result.factors.find(({ id }) => id === "disputes").normalizedBps, 10000);
  await api(url + "/transition", 403, { status: "resolved", version, note: "Unauthorised" }, analyst);
  await api(url + "/transition", 409, { status: "resolved", version, note: "Excess terms", outcome: "agreement",
    agreedPaise: "40001", dueOn: today() });
  await api(url + "/transition", 200, { status: "resolved", version: version++, note: "Signed agreement",
    outcome: "agreement", agreedPaise: "25000", dueOn: datePlusDays(today(), 5) });
  assert.equal((await api(prefix + "/invoices/" + invoice.id)).balancePaise, "100000");
  const resolved = await api(url);
  assert.equal(resolved.resolution.agreedPaise, "25000");
  await api(url + "/transition", 200, { status: "closed", version, note: "Case file complete" });
  assert.equal((await api(path + "/dashboard")).metrics.resolved, 1);
  assert.deepEqual((await api(url)).history.map(({ sequence }) => sequence), [1, 2, 3, 4, 5, 6, 7]);
  await api(prefix + "/reminder-drafts/" + originalDraft + "/send", 409, { approvalId }, owner, randomUUID());
  assert.equal((await api(prefix + "/cash-flow?days=7")).disputedPaise, "0");
}));

test("AI brief selects anonymized evidence and produces grounded correspondence", () => fixture(async ({
  org, api, path, issue, upload, owner,
}) => {
  const invoice = await issue("CONFIDENTIAL");
  const opened = await api(path, 201, { invoiceId: invoice.id, reason: "PRIVATE note about the disputed invoice", category: "delivery" });
  await upload(opened.id, owner, 201);
  const identity = createIdentity();
  const previous = process.env.OVERVIEW_INSIGHTS_SECRET;
  process.env.OVERVIEW_INSIGHTS_SECRET = "synthetic-dispute-analytics-secret-key";
  try {
    const service = new DisputeAssistant(identity, async (url, request) => {
      assert.equal(url.pathname, "/internal/disputes/assist");
      assert.doesNotMatch(request.body, /PRIVATE|CONFIDENTIAL|@example.test|evidence.pdf|delivery proof/);
      const signals = JSON.parse(request.body);
      assert.equal(validateSelections({ evidence: [88], missing: [], checklist: ["review_evidence"], strategy: "request_evidence" }, signals), null);
      return Response.json({ evidence: [0], missing: ["purchase_order"], checklist: ["review_evidence", "verify_statutory_eligibility"],
        strategy: "request_evidence" });
    });
    const result = await service.generate({ cookie: owner.cookie, origin: approvalOrigin }, org.id, opened.id);
    assert.equal(result.evidence[0].kind, "delivery");
    assert.equal(result.facts.invoiceNumber, invoice.number);
    assert.match(result.communication.body, /share the supporting records/);
    assert.deepEqual(result.missing, ["purchase_order"]);
  } finally {
    if (previous === undefined) delete process.env.OVERVIEW_INSIGHTS_SECRET;
    else process.env.OVERVIEW_INSIGHTS_SECRET = previous;
    await identity.pool.end();
  }
}));

test("evidence added during generation requires a fresh dispute brief", () => fixture(async ({
  org, api, path, issue, upload, owner,
}) => {
  const invoice = await issue();
  const dispute = await api(path, 201, { invoiceId: invoice.id, reason: "Review supporting documents" });
  const identity = createIdentity();
  const previous = process.env.OVERVIEW_INSIGHTS_SECRET;
  process.env.OVERVIEW_INSIGHTS_SECRET = "synthetic-dispute-analytics-secret-key";
  try {
    const assistant = new DisputeAssistant(identity, async () => {
      await upload(dispute.id, owner, 201);
      return Response.json({ evidence: [], missing: [], checklist: ["review_evidence"], strategy: "request_evidence" });
    });
    await assert.rejects(assistant.generate({ cookie: owner.cookie, origin: approvalOrigin }, org.id, dispute.id),
      (error) => error.getStatus() === 409 && /evidence changed/.test(error.message));
  } finally {
    if (previous === undefined) delete process.env.OVERVIEW_INSIGHTS_SECRET;
    else process.env.OVERVIEW_INSIGHTS_SECRET = previous;
    await identity.pool.end();
  }
}));

test("finance users open a partial case and review evidence and Indian escalation guidance in Chromium", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_DISPUTES_BROWSER !== "1",
}, () => fixture(async ({ api, org, owner, issue }) => {
  const invoice = await issue("BROWSER");
  await api("/api/auth/organization/set-active", 200, { organizationId: org.id });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(process.env.PAYFLOW_TEST_BROWSER_CHANNEL ? { channel: process.env.PAYFLOW_TEST_BROWSER_CHANNEL } : {});
  try {
    const frontend = process.env.TEST_FRONTEND_URL;
    const context = await browser.newContext({ baseURL: frontend, viewport: { width: 390, height: 844 } });
    const split = owner.cookie.indexOf("=");
    await context.addCookies([{ url: frontend, name: owner.cookie.slice(0, split), value: owner.cookie.slice(split + 1), httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    await page.goto("/workspace/disputes?invoice=" + invoice.id + "#new-case");
    await page.getByRole("heading", { name: "Dispute register" }).waitFor();
    const open = page.getByRole("form", { name: "Open a dispute" });
    await open.getByLabel("Dispute reason").fill("Delivery evidence needs clarification");
    await open.getByLabel("Disputed amount (₹)").fill("400");
    await open.getByLabel("Category").selectOption("delivery");
    await open.getByRole("button", { name: "Open dispute" }).click();
    await page.getByRole("heading", { name: /DSP-/ }).waitFor();
    await page.getByRole("link", { name: "Evidence", exact: true }).click();
    const evidence = page.getByRole("form", { name: "Upload case evidence" });
    await evidence.getByLabel("Evidence type").selectOption("delivery");
    await evidence.getByLabel("Evidence file").setInputFiles({ name: "proof.pdf", mimeType: "application/pdf", buffer: pdf });
    await evidence.getByRole("button", { name: "Upload evidence" }).click();
    await page.getByRole("link", { name: "proof.pdf", exact: true }).waitFor();
    const transition = page.getByRole("form", { name: "Update dispute lifecycle" });
    await transition.getByLabel("Next status").selectOption("in_review");
    await transition.getByLabel("Transition note").fill("Case evidence is ready for review.");
    await transition.getByRole("button", { name: "Update case status" }).click();
    await page.getByText("Delivery disagreement · Under Review", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "MSME escalation", exact: true }).click();
    assert.equal(await page.getByRole("link", { name: "Official MSME ODR portal" }).getAttribute("href"), "https://odr.msme.gov.in/");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally { await browser.close(); }
}));
