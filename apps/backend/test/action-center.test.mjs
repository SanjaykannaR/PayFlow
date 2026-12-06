import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { ActionProjector } from "../dist/modules/action-center/action-projector.js";
import { ActionRecommendation, recommendationChoice } from "../dist/modules/action-center/action-recommendation.js";
import { actionChange, actionPriority, dateInIndia } from "../dist/modules/action-center/action-policy.js";
import { addApprovalMember, approvalAccount, approvalApi, approvalOrigin, removeApprovalAccount } from "./approval-fixture.mjs";

const date = (offset = 0) => new Date(Date.parse(dateInIndia()) + offset * 86_400_000).toISOString().slice(0, 10);

test("action priority rules and structured decisions have deterministic boundaries", () => {
  assert.equal(actionPriority("upcoming_deadline", "2026-12-13", "2026-12-06", "100", null, false).priority, "routine");
  assert.equal(actionPriority("overdue_invoice", "2026-10-21", "2026-12-06", "10000000", "high", false).priority, "critical");
  assert.equal(actionPriority("cash_shortage", "2026-12-13", "2026-12-06", "1", null, true).score, 82);
  assert.equal(actionPriority("upcoming_deadline", "2026-12-06", "2026-12-06", "100000", null, false).priority, "medium");
  assert.throws(() => actionChange({ kind: "dismiss", version: 1 }), { status: 400 });
  assert.throws(() => actionChange({ kind: "snooze", version: 1, until: "2026-02-31" }), { status: 400 });
  assert.equal(recommendationChoice({ choice: "option_2" }), "option_2");
  assert.equal(recommendationChoice({ choice: "option_2", amount: 400 }), null);
});

async function fixture(run) {
  assert.ok(process.env.DATABASE_URL, "Use a disposable migrated database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const actors = [];
  const orgs = [];
  try {
    for (const label of ["Action Owner", "Action Operator", "Other Tenant Manager"]) actors.push(await approvalAccount(label));
    const [owner, member, other] = actors;
    const api = (actor, path, status = 200, body, key = body === undefined ? undefined : randomUUID(), origin = approvalOrigin) =>
      approvalApi(path, status, { cookie: actor.cookie, body, key, origin });
    for (const actor of [owner, other]) orgs.push(await api(actor, "/api/auth/organization/create", 200,
      { slug: "actions-" + randomUUID(), name: "Synthetic Action Center" }));
    const [org, foreign] = orgs;
    await addApprovalMember(pool, org.id, member, "member");
    const prefix = "/api/v1/orgs/" + org.id;
    const center = prefix + "/action-center";
    const post = (path, body, status = 201) => api(owner, path, status, body);
    const customer = await post(prefix + "/customers", { name: "Synthetic Engineering", email: "actions@example.test" });
    const issue = async (suffix, due, amountPaise = "520000") => {
      const draft = await post(prefix + "/invoices", { customerId: customer.id, number: "ACT-" + suffix, dueDate: due,
        items: [{ description: "Synthetic contract", quantity: 1, unitPricePaise: amountPaise }] });
      return post(prefix + "/invoices/" + draft.id + "/issue", {}, 200);
    };
    const pay = (invoice, amountPaise) => post(prefix + "/payments/record", { customerId: customer.id, method: "cash", receivedOn: date(),
      amountPaise, allocations: [{ invoiceId: invoice.id, amountPaise }] });
    const list = (actor = owner, filter = "") => api(actor, center + filter);
    const taskPath = (id) => center + "/tasks/" + id;
    const detail = (id, actor = owner, status = 200) => api(actor, taskPath(id), status);
    const change = (actor, id, version, fields, status = 200, key, origin) =>
      api(actor, taskPath(id) + "/actions", status, { version, ...fields }, key, origin);
    const dirty = () => pool.query("update payflow.action_refreshes set due_at=now() where organization_id=$1", [org.id]);
    await run({ pool, owner, member, other, org, foreign, api, post, prefix, center, customer, issue, pay, list, detail,
      change, taskPath, dirty, projector: new ActionProjector({ pool }) });
  } finally {
    try {
      const ids = orgs.map((org) => org.id);
      if (ids.length) {
        for (const table of ["action_tasks", "approval_requests", "audit_events", "reconciliation_events", "bank_transactions",
          "bank_imports", "collection_follow_ups", "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals",
          "reminder_draft_history", "reminder_drafts", "collection_runs", "dispute_history", "disputes", "payment_actions",
          "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
          await pool.query("delete from payflow." + table + " where organization_id=any($1)", [ids]);
        }
        await pool.query("delete from payflow.organizations where id=any($1)", [ids]);
      }
      for (const actor of actors) await removeApprovalAccount(pool, actor);
    } finally { await pool.end(); }
  }
}

test("real finance events create the nine task categories and resolve conditions without duplicates", () => fixture(async ({
  pool, org, owner, member, other, foreign, api, post, prefix, center, customer, issue, pay, list, detail, dirty, projector,
}) => {
  const overdue = await issue("LATE", date(-50));
  const disputed = await issue("DISPUTE", date(-10), "200000");
  const dueToday = await issue("TODAY", date(), "200000");
  const later = await issue("LATER", date(8), "20000");
  const dispute = await post(prefix + "/disputes", { invoiceId: disputed.id, reason: "Synthetic dispute evidence" });
  const promise = randomUUID();
  const run = randomUUID();
  const draft = randomUUID();
  const snapshot = randomUUID();
  const { rows: [memberRow] } = await pool.query('select "userId" as actor from payflow.member where "organizationId"=$1 and role=$2', [org.id, "owner"]);
  await pool.query(`insert into payflow.payment_promises (organization_id,customer_id,id,due_date,amount_paise)
    values ($1,$2,$3,$4,40000)`, [org.id, customer.id, promise, date(-2)]);
  await pool.query(`insert into payflow.risk_assessments (organization_id,customer_id,id,calculated_on,version,threshold_revision,
    medium_from,high_from,fingerprint,score,category,outstanding_paise,result,invoice_results,behavior)
    values ($1,$2,$3,$4,'synthetic-test',1,35,70,$5,80,'high',520000,'{}','[]','{}')`, [org.id, customer.id, snapshot, date(), "0".repeat(64)]);
  await pool.query("update payflow.risk_schedules set latest_assessment_id=$3 where organization_id=$1 and customer_id=$2",
    [org.id, customer.id, snapshot]);
  await pool.query(`insert into payflow.collection_runs (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at)
    values ($1,$2,$3,$4,$5,now(),now())`, [org.id, run, overdue.id, memberRow.actor, randomUUID().replaceAll("-", "").repeat(2)]);
  await pool.query(`insert into payflow.reminder_drafts (organization_id,id,run_id,recipient,subject,body)
    values ($1,$2,$3,'actions@example.test','Synthetic reminder','Please check your invoice.')`, [org.id, draft, run]);
  await pool.query(`insert into payflow.collection_follow_ups (organization_id,invoice_id,actor_id,language,scheduled_on,due_at,status,attempts)
    values ($1,$2,$3,'en',$4,now(),'failed',3)`, [org.id, overdue.id, owner.id, date(-1)]);
  const form = new FormData();
  form.set("file", new Blob(["Date,Amount,Ref,Text\n" + date(-1) + ",12.21,ACT-BANK,Test credit\n" +
    date(-1) + ",12.21,ACT-BANK,Test credit\n" + date(-1) + ",-2.01,ACT-DEBIT,Test fee\n"], { type: "text/csv" }), "bank.csv");
  form.set("mapping", JSON.stringify({ source: "Synthetic account", date: "Date", amount: "Amount", reference: "Ref", description: "Text", dateFormat: "iso" }));
  const uploaded = await fetch(approvalOrigin + prefix + "/reconciliation/imports", { method: "POST", headers: { Cookie: owner.cookie, Origin: approvalOrigin }, body: form });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  await post(center + "/cash-plan", { cashPaise: "0", outflowsPaise: "5000000" }, 200);

  await Promise.all([projector.runDue(), projector.runDue(), list()]);
  const current = await list();
  const byCategory = new Map(current.items.map((task) => [task.category, task]));
  assert.equal(byCategory.size, 9);
  assert.equal(current.dashboard.today, 2);
  const bankTasks = (await list(owner, "?category=unmatched_bank")).items;
  assert.deepEqual(bankTasks.map((item) => item.amountPaise).sort(), ["1221", "201"]);
  assert.equal((await list(owner, "?category=upcoming_deadline")).items[0].invoiceId, dueToday.id);
  assert.equal(byCategory.get("cash_shortage").priority, "critical");
  assert.equal(byCategory.get("cash_shortage").amountPaise, "4280000");
  const task = current.items.find((item) => item.category === "overdue_invoice" && item.invoiceId === overdue.id);
  await pay(overdue, "100000");
  assert.equal((await detail(task.id)).amountPaise, "420000");
  const position = await api(owner, center + "/cash-plan");
  assert.equal(position.netReceiptsPaise, "100000");
  assert.equal(position.projectedPaise, "-4280000");
  await post(prefix + "/payments/record", { customerId: customer.id, method: "cash", receivedOn: date(), amountPaise: "30000" });
  assert.equal((await detail(byCategory.get("cash_shortage").id)).amountPaise, "4250000");
  const viewed = await list(member);
  assert.ok(viewed.items.every((task) => !["pending_approval", "failed_automation", "cash_shortage"].includes(task.category)));
  await detail(byCategory.get("pending_approval").id, member, 404);
  await api(other, center, 403);
  assert.equal((await api(other, "/api/v1/orgs/" + foreign.id + "/action-center")).items.length, 0);

  const priorApproval = byCategory.get("pending_approval");
  const started = await post(prefix + "/approval-requests", { type: "reminder", resourceId: draft });
  const adopted = (await list(owner, "?category=pending_approval")).items;
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].id, priorApproval.id);
  assert.equal(adopted[0].resourceId, started.approvalRequestId);
  await post(prefix + "/approval-requests/" + started.approvalRequestId + "/decision", { kind: "reject", version: 1, reason: "Synthetic review" }, 200);
  assert.equal((await detail(priorApproval.id)).status, "resolved");

  await pay(disputed, "200000");
  assert.equal((await detail(byCategory.get("unresolved_dispute").id)).status, "open");
  await post(prefix + "/disputes/" + dispute.id + "/transition", { status: "rejected", note: "Synthetic resolution" }, 200);
  assert.equal((await detail(byCategory.get("unresolved_dispute").id)).status, "resolved");
  const bank = bankTasks.find((task) => task.amountPaise === "1221");
  await post(prefix + "/reconciliation/transactions/" + bank.resourceId + "/actions", { kind: "exclude", note: "Test exclusion" }, 200);
  assert.equal((await detail(bank.id)).status, "resolved");
  await post(center + "/cash-plan", { cashPaise: "9000000", outflowsPaise: "5000000" }, 200);
  assert.equal((await detail(byCategory.get("cash_shortage").id)).status, "resolved");

  await pay(overdue, "420000");
  assert.equal((await detail(task.id)).status, "resolved");
  assert.equal((await detail(byCategory.get("failed_automation").id)).status, "resolved");
  assert.equal((await list(owner, "?category=upcoming_deadline")).items.some((item) => item.invoiceId === later.id), false);
  await dirty();
  await projector.runDue(date(2));
  assert.equal((await list(owner, "?category=upcoming_deadline")).items.some((item) => item.invoiceId === later.id), true);
  assert.equal((await detail(task.id)).history.filter((event) => event.action === "generated").length, 1);
}));

test("task actions enforce tenant and assignment boundaries, notifications, snoozes and active occurrence rules", () => fixture(async ({
  pool, owner, member, other, org, api, prefix, center, issue, pay, list, detail, change, taskPath, dirty, projector,
}) => {
  const source = await issue("OPERATIONS", date(-9));
  const [{ id }] = (await list()).items;
  const fresh = await detail(id);
  await change(member, id, fresh.version, { kind: "complete" }, 403);
  await change(member, id, fresh.version, { kind: "assign", assignee: owner.id }, 403);
  await change(owner, id, fresh.version, { kind: "assign", assignee: other.id }, 403);
  await change(member, id, fresh.version, { kind: "assign", assignee: member.id }, 403, randomUUID(), "https://invalid.example.test");
  const key = randomUUID();
  const same = await Promise.all([
    change(owner, id, fresh.version, { kind: "assign", assignee: member.id }, 200, key),
    change(owner, id, fresh.version, { kind: "assign", assignee: member.id }, 200, key),
  ]);
  assert.deepEqual(same[0], same[1]);
  await change(owner, id, fresh.version, { kind: "start" }, 409, key);
  await change(member, id, fresh.version, { kind: "start" }, 409);
  assert.equal((await list(member, "?assignee=me")).dashboard.assigned, 1);
  const inbox = await api(member, center + "/notifications");
  assert.equal(inbox.unread, 1);
  await api(owner, center + "/notifications/read", 404, { id: inbox.items[0].id });
  await api(member, center + "/notifications/read", 200, { id: inbox.items[0].id });
  assert.equal((await api(member, center + "/notifications")).unread, 0);
  const reassigned = await change(owner, id, same[0].version, { kind: "assign", assignee: owner.id });
  await change(member, id, reassigned.version, { kind: "start" }, 403);
  const returnedToMember = await change(owner, id, reassigned.version, { kind: "assign", assignee: member.id });
  const progress = await change(member, id, returnedToMember.version, { kind: "start" });
  assert.equal(progress.status, "in_progress");
  const snoozed = await change(member, id, progress.version, { kind: "snooze", until: date(1) });
  assert.equal(snoozed.status, "snoozed");
  assert.equal((await api(member, center + "/open-count")).count, 0);
  await pool.query("update payflow.action_tasks set snoozed_until=now()-interval '1 second' where organization_id=$1 and id=$2", [org.id, id]);
  await dirty();
  await projector.runDue();
  const awake = await detail(id);
  assert.equal(awake.status, "open");
  assert.equal((await api(member, center + "/notifications")).items[0].kind, "snooze_ended");
  await change(member, id, awake.version, { kind: "dismiss" }, 400);
  await change(member, id, awake.version, { kind: "dismiss", reason: "Finance reviewed the synthetic account" });
  await dirty();
  await projector.runDue();
  assert.equal((await detail(id)).status, "dismissed");

  const payment = await pay(source, "520000");
  assert.equal((await detail(id)).conditionActive, false);
  const returned = await api(owner, prefix + "/payments/" + payment.id + "/reverse", 202, { reason: "Synthetic returned receipt" });
  const { authorizeFixture } = await import("./approval-fixture.mjs");
  await pool.query('update payflow.member set role=$1 where "organizationId"=$2 and "userId"=$3', ["admin", org.id, member.id]);
  assert.equal((await authorizeFixture(pool, prefix, returned.approvalRequestId, member)).status, "executed");
  const reopened = await detail(id);
  assert.equal(reopened.episode, 2);
  assert.equal(reopened.status, "open");
  assert.equal(reopened.assignee, null);
  assert.equal(reopened.history.filter((event) => event.action === "assigned").length, 1);
  assert.equal(reopened.history.filter((event) => event.action === "reassigned").length, 2);
  assert.equal(reopened.history.find((event) => event.action === "dismiss").note, "Finance reviewed the synthetic account");

  if (!process.env.RISK_INSIGHTS_SECRET || process.env.RISK_INSIGHTS_SECRET.length < 32) {
    process.env.RISK_INSIGHTS_SECRET = "synthetic-action-center-credential-long-enough";
  }
  const identity = { pool, trustedOrigins: [approvalOrigin], auth: { api: { getSession: async () => ({ user: { id: owner.id } }) } } };
  let calls = 0;
  const service = new ActionRecommendation(identity, async (_url, request) => {
    calls++;
    const data = JSON.parse(request.body);
    assert.deepEqual(Object.keys(data), ["category", "priority", "reasons", "options"]);
    assert.equal(data.category, "overdue_invoice");
    assert.match(data.options[1], /Check recent receipts/);
    return Response.json({ choice: "option_2" });
  });
  const headers = { origin: approvalOrigin };
  assert.match((await service.generate(headers, org.id, id)).recommendation, /Check recent receipts/);
  assert.equal((await service.generate(headers, org.id, id)).recommendation, (await detail(id)).aiRecommendation);
  assert.equal(calls, 1);
  assert.equal((await api(owner, taskPath(id))).score, reopened.score);
  assert.equal((await list()).dashboard.recommendations, 1);
}));

test("Action Center supports list and Kanban review, assignment and task completion in Chromium", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_ACTION_BROWSER !== "1",
}, () => fixture(async ({ api, owner, org, center, issue }) => {
  await issue("BROWSER", date(-8));
  await api(owner, "/api/auth/organization/set-active", 200, { organizationId: org.id });
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(process.env.PAYFLOW_TEST_BROWSER_CHANNEL ? { channel: process.env.PAYFLOW_TEST_BROWSER_CHANNEL } : {});
  try {
    const frontend = process.env.TEST_FRONTEND_URL;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: frontend });
    const split = owner.cookie.indexOf("=");
    await context.addCookies([{ url: frontend, name: owner.cookie.slice(0, split), value: owner.cookie.slice(split + 1), httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto("/workspace/action-center");
    await page.getByRole("heading", { name: "Action Center" }).waitFor();
    await page.getByRole("combobox", { name: "Category" }).selectOption("overdue_invoice");
    await page.getByRole("button", { name: "Apply filters" }).click();
    await page.waitForURL(/category=overdue_invoice/);
    await page.getByRole("link", { name: "Kanban view" }).click();
    await page.getByRole("region", { name: "Open", exact: true }).getByRole("link", { name: "Follow up on ACT-BROWSER" }).click();
    await page.getByRole("heading", { name: "Follow up on ACT-BROWSER" }).waitFor();
    await page.getByRole("combobox", { name: "Action", exact: true }).selectOption("assign");
    await page.getByLabel("Team member").selectOption(owner.id);
    await page.getByRole("button", { name: "Save action" }).click();
    await page.getByText("Assigned", { exact: true }).first().waitFor();
    await page.getByRole("combobox", { name: "Action", exact: true }).selectOption("start");
    await page.getByRole("button", { name: "Save action" }).click();
    await page.getByText("In progress", { exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Action", exact: true }).selectOption("complete");
    await page.getByRole("button", { name: "Save action" }).click();
    await page.getByText("Completed", { exact: true }).first().waitFor();
    assert.equal((await api(owner, center + "/open-count")).count, 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Back to Action Center" }).click();
    await page.getByText("Notifications · 1 unread").click();
    await page.getByRole("button", { name: "Mark read" }).click();
    await page.getByText("Notifications", { exact: true }).waitFor();
    await page.getByLabel("Available cash (₹)").fill("100");
    await page.getByLabel("Planned outflows (₹)").fill("100000");
    await page.getByRole("button", { name: "Save cash plan" }).click();
    await page.getByRole("link", { name: "Review a potential seven-day cash shortage" }).waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: /1 item to review/ }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally { await browser.close(); }
}));
