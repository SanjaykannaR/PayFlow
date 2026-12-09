import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { dateInIndia } from "../dist/modules/action-center/action-policy.js";
import { ApprovalService } from "../dist/modules/approvals/approval-service.js";
import { CollectionsService } from "../dist/modules/collections/collections.service.js";
import { DeliveryService } from "../dist/modules/collections/delivery.service.js";
import { WorkflowEngine } from "../dist/modules/workflows/workflow-engine.js";
import { definitionInput, nextOccurrence, preview, templates } from "../dist/modules/workflows/workflow-rules.js";
import { addApprovalMember, approvalAccount, approvalApi, approvalOrigin, removeApprovalAccount } from "./approval-fixture.mjs";

const date = (offset = 0) => new Date(Date.parse(dateInIndia()) + offset * 86_400_000).toISOString().slice(0, 10);
const step = (kind, config = {}) => ({ kind, config });
const task = step("create_task", { title: "Synthetic workflow task" });
const rule = (kind = "invoice_created", config = {}, steps = [task]) => ({ name: "Synthetic " + kind, trigger: step(kind, config), conditions: [], steps });

test("validates linear rules, typed conditions, and local calendar schedules", () => {
  const formal = templates[0].definition;
  const definition = definitionInput(formal);
  assert.equal(preview(definition, { daysOverdue: 16, outstandingPaise: "2500001" }).plan.length, 2);
  assert.equal(preview(definition, { daysOverdue: 15, outstandingPaise: "2500001" }).matched, false);
  assert.equal(preview(definition, { daysOverdue: 16, outstandingPaise: "2500000" }).matched, false);
  assert.equal(preview(definition, { daysOverdue: 16 }).matched, false);
  assert.throws(() => definitionInput({ ...formal, edges: [{ source: "a", target: "a" }] }), { status: 400 });
  assert.throws(() => definitionInput(rule("invoice_created", {}, [step("send_email")])), { status: 400 });
  assert.throws(() => definitionInput(rule("risk_changed", {}, [step("recalculate_risk")])), { status: 400 });
  assert.throws(() => definitionInput({ ...formal, steps: [...formal.steps, task] }), { status: 400 });
  assert.throws(() => definitionInput(rule("daily", { time: "24:00" })), { status: 400 });
  assert.throws(() => definitionInput(rule("invoice_created", {}, [step("delay", { minutes: 43200 }), step("delay", { minutes: 1 }), task])), { status: 400 });
  assert.equal(nextOccurrence(step("daily", { time: "00:15" }), new Date("2026-12-10T18:40:00Z")).toISOString(), "2026-12-10T18:45:00.000Z");
  assert.equal(nextOccurrence(step("weekly", { weekday: "Monday", time: "09:00" }),
    new Date("2026-12-07T03:30:00Z")).toISOString(), "2026-12-14T03:30:00.000Z");
});

async function fixture(run) {
  assert.ok(process.env.DATABASE_URL);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const actors = [];
  const organizations = [];
  try {
    for (const name of ["Workflow Owner", "Finance Manager", "Workflow Member", "Other Organization Owner"]) {
      actors.push(await approvalAccount(name));
    }
    const [owner, manager, member, outsider] = actors;
    const api = (path, status = 200, body, actor = owner, key = body === undefined ? undefined : randomUUID()) =>
      approvalApi(path, status, { cookie: actor.cookie, body, key });
    for (const actor of [owner, outsider]) organizations.push(await api("/api/auth/organization/create", 200,
      { slug: "workflows-" + randomUUID(), name: "Synthetic Workflows" }, actor));
    const [org, foreign] = organizations;
    await addApprovalMember(pool, org.id, manager);
    await addApprovalMember(pool, org.id, member, "member");
    const prefix = "/api/v1/orgs/" + org.id;
    const path = prefix + "/workflows";
    const customer = await api(prefix + "/customers", 201, { name: "Synthetic Forgings", email: "forgings@example.test", category: "priority" });
    assert.equal(customer.category, "priority");
    const createInvoice = async (label, dueDate = date(), price = "3000000", issue = true) => {
      const invoice = await api(prefix + "/invoices", 201, { customerId: customer.id, number: "WF-" + label, dueDate,
        items: [{ description: "Synthetic machine part", quantity: 1, unitPricePaise: price }] });
      return issue ? api(prefix + "/invoices/" + invoice.id + "/issue", 200, {}) : invoice;
    };
    const create = (definition, key) => api(path, 201, definition, owner, key);
    const activate = (workflow) => api(path + "/" + workflow.id + "/activation", 200, { version: workflow.version, active: true });
    const createActive = async (definition) => activate(await create(definition));
    const history = (workflow, suffix = "") => api(path + "/" + workflow.id + "/executions" + suffix);
    const detail = (workflow, execution) => api(path + "/" + workflow.id + "/executions/" + execution.id);
    const engine = (provider) => new WorkflowEngine({ pool }, new CollectionsService({ pool }, provider));
    const tick = async (engine, count = 1) => { for (let index = 0; index < count; index++) await engine.runDue(); };
    await run({ pool, api, path, prefix, org, foreign, owner, manager, member, outsider, customer, createInvoice,
      create, activate, createActive, history, detail, engine, tick });
  } finally {
    try {
      const ids = organizations.map(({ id }) => id);
      for (const table of ["workflows", "action_tasks", "approval_requests", "audit_events", "collection_follow_ups",
        "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals", "reminder_draft_history", "reminder_drafts",
        "collection_runs", "dispute_history", "disputes", "payment_actions", "payment_allocations", "payments",
        "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id=any($1)", [ids]);
      }
      await pool.query("delete from payflow.organizations where id=any($1)", [ids]);
      for (const actor of actors) await removeApprovalAccount(pool, actor);
    } finally { await pool.end(); }
  }
}

test("versions, dry runs, tenant isolation, atomic effects, delays, and cancellation", () => fixture(async ({
  pool, api, path, prefix, org, foreign, owner, member, outsider, createInvoice, create, activate, history, detail, engine, tick,
}) => {
  const definition = { ...rule("invoice_created", {}, [task, step("delay", { minutes: 5 }), step("generate_report", { title: "Internal report" })]),
    conditions: [step("customerCategory", { operator: "eq", value: "priority" })] };
  const key = randomUUID();
  const [original, replay] = await Promise.all([create(definition, key), create(definition, key)]);
  assert.equal(original.id, replay.id);
  await api(path, 409, { ...definition, name: "Different payload" }, owner, key);
  await api(path, 403, undefined, member);
  await api(path + "/" + original.id, 403, undefined, outsider);
  await api("/api/v1/orgs/" + foreign.id + "/workflows/" + original.id, 404, undefined, outsider);
  assert.equal((await api(path + "/preview", 200, { definition, facts: { customerCategory: "priority" } })).plan.length, 3);
  assert.equal((await history(original)).items.length, 0);
  await activate(original);
  await createInvoice("FIRST");
  const [execution] = (await history(original)).items;
  const updated = await api(path + "/" + original.id + "/edit", 200, { version: 1, definition: { ...definition, name: "Updated rules" } });
  assert.equal(updated.version, 2);
  assert.equal((await api(path + "/" + original.id + "/versions")).items.length, 2);
  await api(path + "/" + original.id + "/edit", 409, { version: 1, definition: { ...definition, name: "Stale edit" } });
  const copied = await api(path + "/" + original.id + "/duplicate", 201, { version: 1 });
  assert.equal(copied.active, false);
  assert.equal(copied.name, definition.name + " (copy)");
  const worker = engine();
  await Promise.all([tick(worker, 3), tick(engine(), 3)]);
  const delayed = await detail(original, execution);
  assert.equal(delayed.version, 1);
  assert.equal(delayed.log.filter(({ event }) => event === "create_task").length, 1);
  assert.equal(delayed.log.at(-1).event, "delayed");
  const tasks = await api(prefix + "/action-center?category=workflow_task");
  assert.equal(tasks.items.length, 1);
  assert.equal(tasks.items[0].status, "open");
  await api(path + "/" + original.id + "/executions/" + execution.id + "/cancel", 200, {});
  await pool.query("update payflow.workflow_executions set available_at=now() where organization_id=$1", [org.id]);
  await tick(worker, 3);
  assert.equal((await detail(original, execution)).status, "cancelled");
  assert.equal((await detail(original, execution)).log.some(({ event }) => event === "generate_report"), false);
  await api(path + "/" + original.id + "/activation", 200, { version: 2, active: false });
  await createInvoice("INACTIVE");
  assert.equal((await history(original)).items.length, 1);
  const dashboard = (await api(path)).dashboard;
  assert.deepEqual(dashboard, { active: 0, inactive: 2, succeeded: 0, failed: 0, approvals: 0, scheduled: 0 });
  await activate(updated);
  await createInvoice("RECHECK");
  const [next] = (await history(original, "?status=queued")).items;
  await tick(worker, 3);
  await pool.query("update payflow.customers set category='standard' where organization_id=$1", [org.id]);
  await pool.query("update payflow.workflow_executions set available_at=now() where organization_id=$1 and id=$2", [org.id, next.id]);
  await tick(worker, 2);
  const rechecked = await detail(original, next);
  assert.equal(rechecked.status, "skipped");
  assert.equal(rechecked.log.at(-1).event, "conditions_skipped");
  assert.equal(rechecked.log.some(({ event }) => event === "generate_report"), false);
}));

test("committed payment, dispute and risk events and date schedules produce scoped, deduplicated runs", () => fixture(async ({
  pool, api, prefix, org, manager, customer, createInvoice, createActive, history, detail, engine, tick,
}) => {
  const payment = await createActive(rule("payment_received", {}, [step("recalculate_risk"), task]));
  const dispute = await createActive(rule("dispute_created", {}, [step("notify_manager", { title: "Review dispute", manager: manager.id })]));
  const risk = await createActive(rule("risk_changed"));
  const promise = await createActive(rule("promise_missed"));
  const approaching = await createActive(rule("invoice_due_soon", { days: 3 }, [step("schedule_follow_up", { days: 4, language: "en" })]));
  const daily = await createActive(rule("daily", { time: "10:00" }, [step("generate_report", { title: "Receivables" })]));
  const weekly = await createActive(rule("weekly", { time: "11:00", weekday: "Monday" }, [step("generate_report", { title: "Weekly total" })]));
  await pool.query("update payflow.workflows set next_at=now()-interval '1 minute' where organization_id=$1 and trigger in ('daily','weekly')", [org.id]);
  const first = await createInvoice("PARTIAL", date(-1));
  const second = await createInvoice("SOON", date(3));
  await api(prefix + "/payments/record", 201, { customerId: customer.id, receivedOn: date(), method: "cash", amountPaise: "3001000",
    allocations: [{ invoiceId: first.id, amountPaise: "3000000" }, { invoiceId: second.id, amountPaise: "1000" }] });
  const disputed = await createInvoice("DISPUTED", date(8));
  await api(prefix + "/disputes", 201, { invoiceId: disputed.id, reason: "Synthetic dispute" });
  await api(prefix + "/customers/" + customer.id + "/promises", 201, { dueDate: date(-1), amountPaise: "50000" });
  const worker = engine();
  await Promise.all([worker.runSchedule(), engine().runSchedule()]);
  await tick(worker, 6);
  assert.equal((await history(payment, "?limit=1")).items.length, 1);
  const firstPage = await history(payment, "?limit=1");
  const secondPage = await history(payment, "?limit=1&after=" + firstPage.nextCursor);
  assert.notEqual(firstPage.items[0].id, secondPage.items[0].id);
  assert.equal(secondPage.nextCursor, null);
  assert.equal((await history(payment)).items.every(({ status }) => status === "succeeded"), true);
  for (const workflow of [dispute, risk, promise, approaching, daily, weekly]) {
    const { items } = await history(workflow);
    assert.equal(items.length, 1, workflow.name);
    assert.equal(items[0].status, "succeeded", workflow.name + ": " + items[0].error);
  }
  const [report] = (await history(daily)).items;
  assert.equal((await detail(daily, report)).log.find(({ event }) => event === "generate_report").data.outstandingPaise, "5999000");
  assert.equal((await api(prefix + "/action-center/notifications", 200, undefined, manager)).items.some(({ title }) => title === "Review dispute"), true);
  await pool.query("update payflow.workflows set next_at=now() where organization_id=$1 and trigger='invoice_due_soon'", [org.id]);
  await worker.runSchedule();
  assert.equal((await history(approaching)).items.length, 1);
}));

test("AI recovery retries are bounded and an assigned human must approve the exact reminder before one delivery", () => fixture(async ({
  pool, org, api, prefix, path, owner, manager, createInvoice, createActive, history, detail, engine, tick,
}) => {
  const definition = structuredClone(templates[0].definition);
  definition.steps[1].config.manager = manager.id;
  const workflow = await createActive(definition);
  const invoice = await createInvoice("FORMAL", date(-16));
  let aiCalls = 0;
  let approvalWasDeferred = false;
  const artificialProvider = async (_url, request) => {
    aiCalls++;
    if (aiCalls === 1) throw new Error("Synthetic fetch interruption");
    const invoke = async (name, args = {}) => {
      const response = await fetch(new URL("/api/v1/internal/collections/mcp", approvalOrigin), {
        method: "POST", headers: { ...request.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } }),
      });
      const envelope = await response.json();
      assert.equal(response.status, 200);
      assert.ok(!envelope.result.isError, JSON.stringify(envelope));
      return envelope.result.structuredContent;
    };
    assert.equal((await invoke("get_invoice_details")).tone, "formal");
    const saved = await invoke("create_reminder_draft", { tone: "formal", variant: "standard", followUpDays: 3 });
    assert.equal((await invoke("create_approval_request")).state, "workflow_managed");
    await api(prefix + "/approval-requests", 409, { type: "formal_communication", resourceId: saved.draftId });
    assert.equal((await api(prefix + "/approval-requests")).dashboard.pending, 0);
    approvalWasDeferred = true;
    return Response.json({ usage: { promptTokens: 110, completionTokens: 24 } });
  };
  const worker = engine(artificialProvider);
  await worker.runSchedule();
  const [execution] = (await history(workflow)).items;
  const release = () => pool.query("update payflow.workflow_executions set available_at=now() where organization_id=$1", [org.id]);
  await tick(worker, 3);
  assert.equal((await detail(workflow, execution)).log.at(-1).event, "retry_scheduled");
  await release();
  await tick(worker, 3);
  const pending = await detail(workflow, execution);
  assert.equal(pending.status, "waiting_approval", JSON.stringify(pending));
  assert.equal(pending.invoiceId, invoice.id);
  assert.equal(aiCalls, 2);
  assert.equal(approvalWasDeferred, true);
  const approval = prefix + "/approval-requests/" + pending.approvalRequestId;
  const row = await api(approval);
  assert.equal(row.assignedTo, manager.id);
  assert.equal(row.payload.recipient, "forgings@example.test");
  assert.match(row.payload.body, /30000\.00/);
  await api(approval + "/decision", 403, { kind: "approve", version: row.version }, owner);
  await api(approval + "/decision", 200, { kind: "approve", version: row.version }, manager);
  const approvals = new ApprovalService({ pool });
  await approvals.runDue();
  const queued = await api(approval);
  assert.equal(queued.status, "executing");
  await api(path + "/" + workflow.id + "/executions/" + execution.id + "/cancel", 409, {});
  let sent = 0;
  const mailer = new DeliveryService({ pool }, async (grant) => {
    assert.equal(grant.body, row.payload.body);
    assert.equal(grant.recipient, row.payload.recipient);
    sent++;
    return "sent";
  });
  const job = { organizationId: org.id, deliveryId: queued.deliveryId };
  await Promise.all([mailer.process(job), mailer.process(job)]);
  await approvals.runDue();
  await release();
  await tick(worker, 2);
  assert.equal((await detail(workflow, execution)).status, "succeeded");
  assert.equal(sent, 1);
  await createInvoice("CANCEL-APPROVAL", date(-16));
  await pool.query("update payflow.workflows set next_at=now() where organization_id=$1 and id=$2", [org.id, workflow.id]);
  await worker.runSchedule();
  await tick(worker, 4);
  const [second] = (await history(workflow, "?status=waiting_approval")).items;
  assert.ok(second?.approvalRequestId);
  await api(path + "/" + workflow.id + "/executions/" + second.id + "/cancel", 200, {});
  const cancelledApproval = prefix + "/approval-requests/" + second.approvalRequestId;
  assert.equal((await api(cancelledApproval)).status, "cancelled");
  await api(cancelledApproval + "/decision", 409, { kind: "approve", version: 1 }, manager);
}));

test("an expired job or a revoked workflow actor cannot perform queued actions", () => fixture(async ({
  pool, api, path, org, manager, createInvoice, createActive, history, detail, engine, tick,
}) => {
  const expired = await createActive(rule());
  await createInvoice("TIMEOUT");
  const [overdue] = (await history(expired)).items;
  await pool.query("update payflow.workflow_executions set deadline=now()-interval '1 second' where organization_id=$1 and id=$2",
    [org.id, overdue.id]);
  await tick(engine());
  assert.equal((await detail(expired, overdue)).error, "execution_timeout");
  const reviewer = await api(path, 201, rule(), manager);
  await api(path + "/" + reviewer.id + "/activation", 200, { active: true, version: 1 }, manager);
  await createInvoice("ROLE");
  await pool.query('update payflow.member set role=$1 where "organizationId"=$2 and "userId"=$3', ["member", org.id, manager.id]);
  const [revoked] = (await history(reviewer)).items;
  await tick(engine(), 3);
  assert.equal((await detail(reviewer, revoked)).error, "authorization_changed");
  const result = await pool.query("select count(*)::int as count from payflow.action_tasks where organization_id=$1 and resource_id=$2",
    [org.id, reviewer.id]);
  assert.equal(result.rows[0].count, 0);
}));

test("browser users can preview a template, save, activate, and inspect history", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_WORKFLOW_BROWSER !== "1",
}, () => fixture(async ({ api, org, owner }) => {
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
    await page.goto("/workspace/workflows");
    await page.getByRole("link", { name: "Use formal overdue reminder template" }).click();
    await page.getByRole("button", { name: "Run dry test" }).click();
    await page.getByText("Conditions matched. Planned steps:").waitFor().catch(async (error) => {
      assert.fail(await page.getByRole("alert").allTextContents() + "\n" + error.message);
    });
    await page.getByRole("button", { name: "Create workflow" }).click();
    await page.getByRole("heading", { name: "Formal overdue reminder", exact: true }).waitFor();
    await page.getByRole("button", { name: "Activate", exact: true }).click();
    await page.getByRole("button", { name: "Deactivate", exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Execution history", exact: true }).click();
    await page.getByText("No executions match this view.").waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "Versions", exact: true }).click();
    await page.getByRole("heading", { name: "Saved versions" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally { await browser.close(); }
}));
