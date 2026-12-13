import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { ApprovalService } from "../dist/modules/approvals/approval-service.js";
import { CollectionsService } from "../dist/modules/collections/collections.service.js";
import { CollectionScheduler } from "../dist/modules/collections/collection-scheduler.js";
import { DeliveryService } from "../dist/modules/collections/delivery.service.js";
import { collectionTone, draftPlan, renderReminder } from "../dist/modules/collections/collection-policy.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("collection strategy and bilingual templates use validated facts", () => {
  assert.equal(collectionTone(3, { settled: 3, late: 3 }), "friendly");
  assert.equal(collectionTone(-4, { settled: 4, late: 1 }), "polite");
  assert.equal(collectionTone(-4, { settled: 4, late: 3 }), "firm");
  assert.equal(collectionTone(-31, { settled: 0, late: 0 }), "formal");
  assert.throws(() => draftPlan({ tone: "friendly", variant: "documents", followUpDays: 4 }, "formal"), { status: 400 });
  assert.throws(() => draftPlan({ tone: "formal", variant: "documents", followUpDays: 4, recipient: "intruder@example.test" }, "formal"), { status: 400 });
  const plan = draftPlan({ tone: "formal", variant: "documents", followUpDays: 4 }, "formal");
  const invoice = { number: "INV-POLICY", dueDate: day(-45), balancePaise: 5001n };
  const tamil = renderReminder("ta", plan, "Synthetic Customer", invoice, day(), day(7));
  assert.match(tamil.subject, /விலைப்பட்டியல்/);
  assert.match(tamil.body, /INR 50\.01/);
  assert.match(tamil.body, /Synthetic Customer/);
  assert.equal(tamil.recommendedOn, day(8));
  const english = renderReminder("en", plan, "Synthetic Customer", invoice, day(), null);
  assert.match(english.subject, /INV-POLICY/);
  assert.equal(english.recommendedOn, day(4));
});

test("overdue invoice to Tamil draft, human approval, sandbox delivery and audit through the collections workspace", async () => {
  assert.ok(process.env.DATABASE_URL, "Use a disposable PostgreSQL database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const email = "collector-" + suffix + "@example.test";
  const recipient = "billing-" + suffix + "@example.test";
  const slug = "collections-" + suffix;
  let cookie;
  async function request(path, expected, body, method, key) {
    const response = await fetch(new URL(path, origin), { method: method ?? (body === undefined ? "GET" : "POST"), headers: {
      Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(key ? { "Idempotency-Key": key } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, expected, await response.clone().text());
    return response;
  }
  const json = async (...args) => (await request(...args)).json();
  try {
    const register = await request("/api/auth/sign-up/email", 200, { name: "Synthetic Collector", email, password: "Test-" + suffix });
    cookie = register.headers.getSetCookie().map((value) => value.split(";")[0]).find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    const org = await json("/api/auth/organization/create", 200, { slug, name: "Synthetic Collections" });
    const prefix = "/api/v1/orgs/" + org.id;
    const { rows: [member] } = await pool.query('select "userId" as id from payflow.member where "organizationId"=$1', [org.id]);
    const identity = { pool, trustedOrigins: [origin], auth: { api: { getSession: async () => ({ user: { id: member.id } }) } } };
    const customer = await json(prefix + "/customers", 201, { name: "Synthetic Tamil Customer", email: recipient });
    async function invoice(number, dueDate, amount = "30003") {
      const draft = await json(prefix + "/invoices", 201, { customerId: customer.id, number, dueDate,
        items: [{ description: "Synthetic services", quantity: 1, unitPricePaise: amount }] });
      return json(prefix + "/invoices/" + draft.id + "/issue", 200, {});
    }
    const old = await invoice("PAID-HISTORY", day(-60), "10000");
    await json(prefix + "/payments/record", 201, { customerId: customer.id, method: "cash", receivedOn: day(-40), amountPaise: "10000",
      allocations: [{ invoiceId: old.id, amountPaise: "10000" }] }, "POST", randomUUID());
    const open = await invoice("AGENT-TAMIL", day(-45));
    const pending = await json(prefix + "/collection-workspace?tab=queue", 200);
    assert.equal(pending.dashboard.highPriority, 1);
    assert.equal(pending.items[0].id, open.id);
    const inbox = [];
    const worker = new ApprovalService(identity);
    const delivery = new DeliveryService(identity, async (approval) => {
      assert.match(approval.recipient, /@example\.test$/);
      inbox.push(approval);
      return "sent";
    });

    let forceFailure = false;
    let attempts = 0;
    const collections = new CollectionsService(identity, async (_url, options) => {
      attempts++;
      if (forceFailure) return new Response(null, { status: 502 });
      const authorization = options.headers.Authorization;
      async function mcp(method, params) {
        const result = await fetch(new URL("/api/v1/internal/collections/mcp", origin), {
          method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        assert.equal(result.status, 200, await result.clone().text());
        return (await result.json()).result;
      }
      const invoke = async (name, args = {}) => mcp("tools/call", { name, arguments: args });
      assert.equal((await mcp("tools/list")).tools.length, 8);
      assert.equal((await invoke("get_customer_payment_history", { organizationId: randomUUID() })).isError, true);
      const context = (await invoke("get_invoice_details")).structuredContent;
      if (context.eligibility === "disputed") {
        assert.equal((await invoke("create_approval_request")).structuredContent.state, "dispute_review");
        return Response.json({ reviewRequested: true });
      }
      if (context.duplicate) return new Response(null, { status: 409 });
      const overdue = (await invoke("get_overdue_invoices")).structuredContent;
      const history = (await invoke("get_customer_payment_history")).structuredContent;
      const risk = (await invoke("get_customer_risk_assessment")).structuredContent;
      const communications = (await invoke("get_communication_history")).structuredContent;
      const promises = (await invoke("get_payment_promises")).structuredContent;
      assert.ok(Array.isArray(overdue.items));
      assert.equal(history.late, 1);
      assert.equal(risk.version, "collection-risk-v1");
      assert.equal(typeof risk.score, "number");
      assert.ok(Array.isArray(communications.items));
      assert.equal(promises.open, 0);
      assert.equal((await invoke("create_approval_request")).isError, true);
      const draft = (await invoke("create_reminder_draft", {
        tone: context.tone, variant: "documents", followUpDays: 5,
      })).structuredContent;
      assert.ok(draft.draftId);
      const approval = (await invoke("create_approval_request")).structuredContent;
      assert.equal(approval.state, "pending");
      assert.equal(approval.draftId, draft.draftId);
      return Response.json({ ...draft, usage: { promptTokens: 81, completionTokens: 22 } });
    });
    const scheduler = new CollectionScheduler(identity, collections);
    const headers = { origin };
    const configure = (id) => json(prefix + "/collection-workspace/follow-ups/" + id, 200, { scheduledOn: day(), language: "ta" }, "PUT");
    await configure(open.id);
    await Promise.all([scheduler.runDue(), scheduler.runDue()]);
    assert.equal(attempts, 1);
    const scheduled = (await json(prefix + "/collection-workspace?tab=scheduled", 200)).items[0];
    assert.equal(scheduled.status, "drafted");
    const run = await json(prefix + "/collection-runs/" + scheduled.runId, 200);
    assert.equal(run.promptTokens, 81);
    assert.equal(run.completionTokens, 22);
    assert.equal(run.status, "drafted");
    const draftPath = prefix + "/reminder-drafts/" + run.draftId;
    const draft = await json(draftPath, 200);
    assert.match(draft.subject, /விலைப்பட்டியல்/);
    assert.match(draft.body, /INR 300\.03/);
    assert.equal(draft.tone, "formal");
    assert.equal(draft.approvalId, null);
    assert.ok(draft.approvalRequestId);
    assert.ok(draft.approvalRequestedAt);
    assert.equal((await json(prefix + "/collection-workspace?tab=drafts", 200)).dashboard.pendingApprovals, 1);
    assert.equal(inbox.length, 0);
    const replay = await collections.submit(headers, org.id, open.id, randomUUID(), "en");
    assert.equal((await collections.status({}, org.id, replay.runId)).outcome, "ineligible");
    assert.equal((await json(prefix + "/collection-workspace?tab=drafts", 200)).items.length, 1);
    await json(draftPath + "/send", 404, { approvalId: randomUUID() }, "POST", randomUUID());
    await json(draftPath + "/approve", 409, { revision: 1 });
    const approvalPath = prefix + "/approval-requests/" + draft.approvalRequestId;

    let deliveryId;
    if (process.env.TEST_FRONTEND_URL && process.env.PAYFLOW_TEST_COLLECTION_BROWSER === "1") {
      await json("/api/auth/organization/set-active", 200, { organizationId: org.id });
      const base = process.env.TEST_FRONTEND_URL;
      const { chromium } = await import("playwright");
      const channel = process.env.PAYFLOW_TEST_BROWSER_CHANNEL;
      const browser = await chromium.launch(channel ? { channel } : {});
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: base });
        const separator = cookie.indexOf("=");
        await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: base, httpOnly: true }]);
        const page = await context.newPage();
        await page.goto("/workspace/ai-collection?tab=drafts&draft=" + run.draftId);
        await page.getByRole("link", { name: "Open approval request" }).click();
        await page.getByLabel("Decision").selectOption("edit_approve");
        await page.getByLabel("Subject", { exact: true }).fill("Reviewed synthetic Tamil reminder");
        await page.getByRole("button", { name: "Edit and approve" }).click();
        await page.getByText("Approved and queued for execution.", { exact: true }).first().waitFor();
        assert.equal(inbox.length, 0);
        await worker.runDue();
        deliveryId = (await json(approvalPath, 200)).deliveryId;
        await delivery.process({ organizationId: org.id, deliveryId });
        await worker.runDue();
        await page.reload();
        await page.getByText("Email accepted for delivery", { exact: true }).first().waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.setViewportSize({ width: 1440, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      } finally { await browser.close(); }
    } else {
      await json(approvalPath + "/decision", 200,
        { kind: "edit_approve", version: 1, subject: "Reviewed synthetic Tamil reminder", body: draft.body }, "POST", randomUUID());
      assert.equal(inbox.length, 0);
      await worker.runDue();
      deliveryId = (await json(approvalPath, 200)).deliveryId;
      await delivery.process({ organizationId: org.id, deliveryId });
      await worker.runDue();
    }
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].recipient, recipient);
    assert.equal(inbox[0].subject, "Reviewed synthetic Tamil reminder");
    const approved = await json(approvalPath, 200);
    assert.equal(approved.status, "executed");
    assert.equal(approved.version, 2);
    assert.equal(approved.versions[1].payload.subject, draft.subject);
    assert.match(inbox[0].body, /நிலுவைத் தொகை/);
    await delivery.process({ organizationId: org.id, deliveryId });
    assert.equal(inbox.length, 1);
    assert.equal((await json(prefix + "/collection-workspace?tab=communications", 200)).items[0].status, "sent");
    const activity = await json(prefix + "/collection-runs/" + run.runId + "/history?limit=100", 200);
    for (const action of ["collections.risk_read", "collections.approval_requested", "collections.draft_approved", "collections.delivery_sent"]) {
      assert.ok(activity.items.some((event) => event.action === action), action);
    }

    const disputed = await invoice("AGENT-DISPUTED", day(-7));
    const dispute = await json(prefix + "/disputes", 201, { invoiceId: disputed.id, reason: "Synthetic line-item review" });
    await configure(disputed.id);
    await scheduler.runDue();
    const review = (await json(prefix + "/collection-workspace?tab=scheduled", 200)).items.find((item) => item.invoiceId === disputed.id);
    assert.equal(review.status, "review");
    assert.equal((await json(prefix + "/collection-runs/" + review.runId, 200)).draftId, null);
    const escalation = (await json(prefix + "/approval-requests?type=dispute_escalation", 200)).items[0];
    const escalationPath = prefix + "/approval-requests/" + escalation.id;
    await json(escalationPath + "/decision", 200, { kind: "approve", version: 1 }, "POST", randomUUID());
    await worker.runDue();
    assert.equal((await json(escalationPath, 200)).status, "executed");
    assert.equal((await json(prefix + "/disputes/" + dispute.id, 200)).status, "escalated");

    const stale = await invoice("AGENT-CHANGED", day(-9));
    const staleRun = await collections.submit(headers, org.id, stale.id, randomUUID());
    const staleDraft = (await collections.status({}, org.id, staleRun.runId)).draftId;
    const stalePath = prefix + "/reminder-drafts/" + staleDraft;
    const staleApproval = prefix + "/approval-requests/" + (await json(stalePath, 200)).approvalRequestId;
    await json(staleApproval + "/decision", 200, { kind: "approve", version: 1 }, "POST", randomUUID());
    await worker.runDue();
    const { deliveryId: staleDelivery } = await json(staleApproval, 200);
    await json(prefix + "/payments/record", 201, { customerId: customer.id, method: "cash", receivedOn: day(), amountPaise: "333",
      allocations: [{ invoiceId: stale.id, amountPaise: "333" }] }, "POST", randomUUID());
    await delivery.process({ organizationId: org.id, deliveryId: staleDelivery });
    await worker.runDue();
    assert.equal((await delivery.status({}, org.id, staleDelivery)).status, "blocked");
    assert.equal((await json(staleApproval, 200)).status, "failed");
    assert.equal((await json(stalePath, 200)).status, "needs_revision");
    assert.equal(inbox.length, 1);

    const settled = await invoice("AGENT-SETTLED", day(-10));
    const settledRun = await collections.submit(headers, org.id, settled.id, randomUUID());
    const settledDraft = (await collections.status({}, org.id, settledRun.runId)).draftId;
    const settledApproval = prefix + "/approval-requests/" +
      (await json(prefix + "/reminder-drafts/" + settledDraft, 200)).approvalRequestId;
    await json(prefix + "/payments/record", 201, { customerId: customer.id, method: "cash", receivedOn: day(), amountPaise: "30003",
      allocations: [{ invoiceId: settled.id, amountPaise: "30003" }] }, "POST", randomUUID());
    assert.equal((await json(prefix + "/approval-requests/pending-count", 200)).count, 0);
    await json(settledApproval + "/decision", 409, { kind: "approve", version: 1 }, "POST", randomUUID());
    await worker.runDue();
    const cancelled = await json(settledApproval, 200);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.history.at(-1).action, "cancelled");
    assert.equal(cancelled.deliveryId, null);

    forceFailure = true;
    const retryInvoice = await invoice("AGENT-RETRY", day(-6));
    await configure(retryInvoice.id);
    for (let iteration = 0; iteration < 3; iteration++) {
      await scheduler.runDue();
      if (iteration < 2) await pool.query("update payflow.collection_follow_ups set due_at=now() where organization_id=$1 and invoice_id=$2",
        [org.id, retryInvoice.id]);
    }
    const failed = (await json(prefix + "/collection-workspace?tab=scheduled", 200)).items.find((item) => item.invoiceId === retryInvoice.id);
    assert.equal(failed.attempts, 3);
    assert.equal(failed.status, "failed");
  } finally {
    try {
      for (const table of ["audit_events", "collection_follow_ups", "reminder_delivery_attempts", "reminder_deliveries",
        "reminder_approvals", "reminder_draft_history", "reminder_drafts", "collection_runs", "dispute_history",
        "disputes", "payment_actions", "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id in (select id from payflow.organizations where slug=$1)", [slug]);
      }
      await pool.query("delete from payflow.organizations where slug=$1", [slug]);
      await pool.query('delete from payflow."user" where email=$1', [email]);
    } finally { await pool.end(); }
  }
});
