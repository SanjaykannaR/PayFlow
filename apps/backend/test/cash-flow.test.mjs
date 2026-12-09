import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { dateInIndia } from "../dist/modules/action-center/action-policy.js";
import { CashAi, validateCashChoices } from "../dist/modules/cash-flow/cash-ai.js";
import { forecast, obligations, isOccurrence, allocatePromises } from "../dist/modules/cash-flow/cash-forecast.js";
import { assumptionsInput, defaultAssumptions } from "../dist/modules/cash-flow/cash-input.js";
import { createIdentity } from "../dist/modules/identity/auth.js";
import { datePlusDays } from "../dist/modules/invoices/invoice-input.js";
import { addApprovalMember, approvalAccount, approvalApi, approvalOrigin, authorizeFixture, removeApprovalAccount } from "./approval-fixture.mjs";

const due = (offset = 0) => datePlusDays(dateInIndia(), offset);

test("recurrence preserves the anchor and handles months, leap years, and settled instances", () => {
  const entry = { id: "expense", name: "Rent", category: "rent", amountPaise: 5000n, dueOn: "2028-01-31",
    endsOn: "2028-03-31", frequency: "monthly" };
  assert.deepEqual(obligations([entry], new Set(["expense:2028-02-29"]), "2028-04-30").map(({ dueOn }) => dueOn),
    ["2028-01-31", "2028-03-31"]);
  assert.equal(isOccurrence(entry, "2028-02-29"), true);
  assert.equal(isOccurrence(entry, "2028-02-28"), false);
  assert.equal(isOccurrence(entry, "2028-04-30"), false);
  const yearly = { ...entry, dueOn: "2028-02-29", endsOn: null, frequency: "yearly" };
  assert.equal(isOccurrence(yearly, "2029-02-28"), true);
  assert.equal(isOccurrence(yearly, "2032-02-29"), true);
});

test("paise arithmetic, timing, exclusions, and promise allocations are deterministic", () => {
  const invoice = (id, balancePaise, extras = {}) => ({ id, number: "WF-" + id, customerId: "C", dueOn: "2026-12-07",
    expectedOn: null, disputed: false, historyDays: null, balancePaise, ...extras });
  const invoices = [invoice("A", "101"), invoice("B", "100"), invoice("D", "500", { disputed: true })];
  const promises = [
    { id: "p1", customerId: "C", dueOn: "2026-12-10", createdOn: "2026-12-02", recordedAtMs: Date.parse("2026-12-02T00:00Z"), amountPaise: "100" },
    { id: "p2", customerId: "C", dueOn: "2026-12-17", createdOn: "2026-12-03", recordedAtMs: Date.parse("2026-12-03T00:00Z"), amountPaise: "80" },
  ];
  const receipts = [
    { id: "backfill", customerId: "C", recordedAtMs: Date.parse("2026-12-04T00:00Z"), receivedOn: "2026-12-01", amountPaise: "100" },
    { id: "pmt", customerId: "C", recordedAtMs: Date.parse("2026-12-04T01:00Z"), receivedOn: "2026-12-04", amountPaise: "105" },
  ];
  const allocation = allocatePromises(invoices, promises, receipts, "2026-12-08");
  assert.deepEqual(allocation.entries.map(({ invoiceId, amountPaise }) => [invoiceId, amountPaise]), [["A", 75n]]);
  const inputs = { today: "2026-12-08", days: 7, opening: 90n, assumptions: defaultAssumptions, invoices, promises, receipts,
    entries: [{ id: "x", name: "Rent", dueOn: "2026-12-09", category: "rent", amountPaise: 100n }] };
  const report = forecast(inputs);
  assert.equal(report.disputedPaise, "500");
  assert.equal(report.scenarios.expected.incomingPaise, "107");
  assert.equal(report.scenarios.expected.closingPaise, "97");
  assert.equal(report.scenarios.expected.minimumPaise, "-10");
  assert.equal(report.scenarios.expected.shortagePaise, "10");
  assert.deepEqual(report.scenarios.expected.shortageDates, ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]);
  assert.equal(report.scenarios.conservative.closingPaise, "-10");
  assert.equal(report.scenarios.optimistic.closingPaise, "116");
  assert.equal(forecast({ ...inputs, opening: null }).scenarios.expected.closingPaise, null);
  assert.throws(() => assumptionsInput({ ...defaultAssumptions, expected: { rateBps: 10_000, delayDays: 30 } }), { status: 400 });
  const half = forecast({ ...inputs, invoices: [invoice("one", "1")], promises: [], receipts: [], entries: [],
    assumptions: { ...defaultAssumptions, expected: { rateBps: 5000, delayDays: 0 } } });
  assert.equal(half.scenarios.expected.incomingPaise, "1");
  const historical = forecast({ ...inputs, days: 30, invoices: [invoice("late", "100", { dueOn: "2026-12-15", historyDays: 4 })],
    promises: [], receipts: [], entries: [] });
  assert.equal(historical.scenarios.expected.trend.find(({ inflowPaise }) => inflowPaise !== "0").date, "2026-12-26");
});

async function fixture(run) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const users = [];
  const orgs = [];
  try {
    for (const name of ["Cash Owner", "Cash Viewer", "Foreign Owner"]) users.push(await approvalAccount(name));
    const [owner, member, other] = users;
    const api = (path, status = 200, body, actor = owner, key = body === undefined ? undefined : randomUUID()) =>
      approvalApi(path, status, { cookie: actor.cookie, body, key });
    for (const actor of [owner, other]) orgs.push(await api("/api/auth/organization/create", 200,
      { slug: "cash-flow-" + randomUUID(), name: "Synthetic Cash Flow" }, actor));
    const [org, foreign] = orgs;
    await addApprovalMember(pool, org.id, member, "member");
    const prefix = "/api/v1/orgs/" + org.id;
    const path = prefix + "/cash-flow";
    const customer = await api(prefix + "/customers", 201, { name: "Synthetic Cash Customer", email: "cash@example.test" });
    const issue = async (suffix, date, price) => {
      const draft = await api(prefix + "/invoices", 201, { customerId: customer.id, number: "CF-" + suffix, dueDate: date,
        items: [{ description: "Synthetic item", quantity: 1, unitPricePaise: price }] });
      return api(prefix + "/invoices/" + draft.id + "/issue", 200, {});
    };
    const receive = (invoice, amountPaise) => api(prefix + "/payments/record", 201, { customerId: customer.id,
      method: "cash", receivedOn: due(), amountPaise, allocations: [{ invoiceId: invoice.id, amountPaise }] });
    const plan = (name, amountPaise, category, dueOn = due(1), frequency = "once") =>
      ({ name, amountPaise, category, dueOn, frequency, endsOn: null });
    const entry = (input) => api(path + "/entries", 201, input);
    const settle = (row, key = randomUUID(), occurrence = row.dueOn, expected = 200) =>
      api(path + "/entries/" + row.id + "/status", expected, { version: row.version, dueOn: occurrence,
        state: "settled", settledOn: due() }, owner, key);
    const view = (days = 30, actor = owner) => api(path + "?days=" + days, 200, undefined, actor);
    await run({ pool, api, path, prefix, org, foreign, owner, member, other, customer, issue, receive, plan, entry, settle, view });
  } finally {
    try {
      const ids = orgs.map(({ id }) => id);
      for (const table of ["cash_invoice_dates", "action_tasks", "approval_requests", "audit_events", "dispute_history", "disputes", "payment_actions",
        "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id=any($1)", [ids]);
      }
      await pool.query("delete from payflow.organizations where id=any($1)", [ids]);
      for (const actor of users) await removeApprovalAccount(pool, actor);
    } finally { await pool.end(); }
  }
}

test("cash checkpoints, partial receipts, promises, and settled plans reconcile without duplicate cash", () => fixture(async ({
  api, prefix, path, pool, org, member, other, customer, issue, receive, plan, entry, settle, view,
}) => {
  assert.equal((await view(7, member)).openingPaise, null);
  await api(path + "/balance", 403, { version: 0, openingPaise: "500000" }, member);
  await api(path, 403, undefined, other);
  const invoice = await issue("PARTIAL", due(-2), "300000");
  const disputed = await issue("DISPUTED", due(-2), "100000");
  await receive(invoice, "100000");
  await api(path + "/balance", 200, { version: 0, openingPaise: "500000" });
  await api(prefix + "/customers/" + customer.id + "/promises", 201, { dueDate: due(3), amountPaise: "120000" });
  const payment = await receive(invoice, "50000");
  await api(prefix + "/disputes", 201, { invoiceId: disputed.id, reason: "Synthetic dispute" });
  const salary = await entry(plan("Salary", "10000", "salary"));
  await settle(salary);
  await settle(await entry(plan("Refund from vendor", "15000", "income")));
  await entry(plan("Planned refund", "20000", "income", due(4)));
  const rent = await entry(plan("Rent", "600000", "rent"));
  await api(path + "/expected-date", 200, { invoiceId: invoice.id, expectedOn: due(5) });
  const current = await view(7);
  assert.equal(current.openingPaise, "555000");
  assert.equal(current.disputedPaise, "100000");
  assert.equal(current.scenarios.expected.sources.invoicesPaise, "68000");
  assert.equal(current.scenarios.expected.sources.promisesPaise, "70000");
  assert.equal(current.scenarios.expected.sources.manualPaise, "20000");
  assert.equal(current.scenarios.expected.outgoingPaise, "600000");
  assert.equal(current.scenarios.expected.closingPaise, "113000");
  assert.equal(current.scenarios.expected.minimumPaise, "-45000");
  const tasks = await api(prefix + "/action-center?category=cash_shortage");
  assert.equal(tasks.items[0].source, "cash_flow");
  assert.equal(tasks.items[0].amountPaise, "45000");
  assert.equal((await api(prefix + "/action-center/cash-plan")).source, "cash_flow");
  await api(prefix + "/action-center/cash-plan", 409, { cashPaise: "1000", outflowsPaise: "500" });
  const saved = await api(path + "/snapshots", 201, { days: 7 });
  await api(path + "/entries/" + rent.id + "/edit", 200, { version: rent.version, entry: plan("Rent", "100000", "rent") });
  const history = await api(path + "/snapshots/" + saved.id);
  assert.equal(history.report.scenarios.expected.closingPaise, "113000");
  assert.equal((await view(7)).scenarios.expected.closingPaise, "613000");
  const reversal = await api(prefix + "/payments/" + payment.id + "/reverse", 202, { reason: "Synthetic correction" });
  await pool.query('update payflow.member set role=$1 where "organizationId"=$2 and "userId"=$3', ["admin", org.id, member.id]);
  assert.equal((await authorizeFixture(pool, prefix, reversal.approvalRequestId, member)).status, "executed");
  assert.equal((await view(7)).openingPaise, "505000");
  await api(path + "/balance", 200, { version: 1, openingPaise: "505000" });
  assert.equal((await view(7)).openingPaise, "505000");
}));

test("cash plans and snapshots enforce tenant, version, and idempotency boundaries while simulations stay read-only", () => fixture(async ({
  api, path, pool, org, foreign, owner, member, other, issue, plan, entry, settle, view,
}) => {
  const invoice = await issue("WHAT-IF", due(1), "100001");
  await api(path + "/balance", 200, { version: 0, openingPaise: "11000" });
  const rent = await entry(plan("Recurring rent", "7000", "rent", due(), "monthly"));
  const key = randomUUID();
  const [first, replay] = await Promise.all([settle(rent, key), settle(rent, key)]);
  assert.deepEqual(first, replay);
  await settle(rent, randomUUID(), rent.dueOn, 409);
  const next = await api(path + "/entries/" + rent.id + "/edit", 200,
    { version: rent.version, entry: plan("Renewed rent", "7500", "rent", due(), "monthly") });
  await api(path + "/entries/" + rent.id + "/edit", 409, { version: rent.version, entry: plan("Stale edit", "1", "rent", due(), "monthly") });
  await api(path + "/entries/" + rent.id + "/edit", 409,
    { version: next.version, entry: plan("Move schedule", "7500", "rent", due(1), "monthly") });
  const directory = await api(path + "/entries");
  assert.equal(directory.items[0].history[0].amountPaise, "7000");
  assert.equal(directory.items[0].amountPaise, "7500");
  await api("/api/v1/orgs/" + foreign.id + "/cash-flow/entries/" + rent.id + "/edit", 404,
    { version: next.version, entry: plan("Foreign", "1", "rent") }, other);
  const baseline = await view(90);
  assert.equal(baseline.openingPaise, "4000");
  const occurrence = baseline.obligations[0];
  assert.ok(occurrence);
  const output = await api(path + "/simulate", 200, {
    days: 90, invoiceDates: [{ invoiceId: invoice.id, date: due(40) }],
    expenseChanges: [{ entryId: rent.id, dueOn: occurrence.dueOn, amountPaise: "0" }],
    extraExpenses: [{ title: "Scenario only", date: due(1), amountPaise: "16000" }],
  }, member);
  assert.notEqual(output.scenarios.expected.closingPaise, baseline.scenarios.expected.closingPaise);
  assert.equal(output.baselineClosingPaise.expected, baseline.scenarios.expected.closingPaise);
  assert.equal(output.scenarios.expected.trend.find(({ inflowPaise }) => inflowPaise !== "0").date, due(40));
  assert.equal(output.obligations.some(({ name }) => name === "Scenario only"), true);
  assert.deepEqual(await view(90), baseline);
  const metrics = await pool.query("select count(*)::int as count from payflow.cash_snapshots where organization_id=$1", [org.id]);
  assert.equal(metrics.rows[0].count, 0);
  const snapshotKey = randomUUID();
  const snapshots = await Promise.all([
    api(path + "/snapshots", 201, { days: 90 }, owner, snapshotKey),
    api(path + "/snapshots", 201, { days: 90 }, owner, snapshotKey),
  ]);
  assert.equal(snapshots[0].id, snapshots[1].id);
  await api("/api/v1/orgs/" + foreign.id + "/cash-flow/snapshots/" + snapshots[0].id, 404, undefined, other);
  const newRules = { ...defaultAssumptions, expected: { rateBps: 9000, delayDays: 5 } };
  await api(path + "/assumptions", 200, { version: 1, assumptions: newRules });
  await api(path + "/assumptions", 409, { version: 1, assumptions: defaultAssumptions });
  assert.deepEqual((await view()).assumptions, newRules);
  await api(path + "/entries/" + rent.id + "/status", 200, { version: next.version, dueOn: occurrence.dueOn, state: "cancelled" });
  assert.equal((await view(90)).obligations.some(({ id, dueOn }) => id === rent.id && dueOn === occurrence.dueOn), false);
}));

test("cash AI receives bounded evidence and returns only grounded invoice choices", () => fixture(async ({
  owner, org, issue, pool,
}) => {
  const invoice = await issue("PRIVATE-NUMBER", due(-5), "10000");
  const identity = createIdentity();
  const previous = process.env.OVERVIEW_INSIGHTS_SECRET;
  process.env.OVERVIEW_INSIGHTS_SECRET = "synthetic-cash-insights-transport-key";
  try {
    const ai = new CashAi(identity, async (url, request) => {
      assert.equal(url.pathname, "/internal/analytics/cash-flow");
      assert.doesNotMatch(request.body, /PRIVATE-NUMBER|Synthetic Cash Customer|@example.test/);
      const signals = JSON.parse(request.body);
      assert.equal(signals.candidates[0].balancePaise, "10000");
      assert.equal(validateCashChoices({ topics: ["missing_balance"], priorities: [88] }, signals), null);
      return Response.json({ topics: ["missing_balance", "collection_assumptions"], priorities: [0] });
    });
    const result = await ai.explain({ cookie: owner.cookie, origin: approvalOrigin }, org.id, 30);
    assert.equal(result.priorities[0].id, invoice.id);
    assert.equal(result.explanations.length, 2);
    await assert.rejects(ai.explain({ cookie: owner.cookie, origin: approvalOrigin }, org.id, 30), { status: 429 });
    const events = await pool.query("select action from payflow.audit_events where organization_id=$1 and action like 'cash.explanation_%' order by created_at",
      [org.id]);
    assert.deepEqual(events.rows.map(({ action }) => action), ["cash.explanation_started", "cash.explanation_completed"]);
  } finally {
    if (previous === undefined) delete process.env.OVERVIEW_INSIGHTS_SECRET;
    else process.env.OVERVIEW_INSIGHTS_SECRET = previous;
    await identity.pool.end();
  }
}));

test("cash workspace supports expenses, simulation, and snapshot review on mobile and desktop", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_CASH_BROWSER !== "1",
}, () => fixture(async ({ api, owner, org }) => {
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
    await page.goto("/workspace/cash-flow");
    await page.getByLabel("Available cash (₹)").fill("10000");
    await page.getByRole("button", { name: "Confirm balance" }).click();
    await page.getByRole("img", { name: "Projected daily closing balances for the three forecast scenarios" }).waitFor();
    await page.getByRole("link", { name: "7 days", exact: true }).click();
    await page.getByRole("link", { name: "Expenses and income" }).click();
    const form = page.getByRole("form", { name: "Create expense or income" });
    await form.getByLabel("Name").fill("Team salaries");
    await form.getByLabel("Category").selectOption("salary");
    await form.getByLabel("Amount (₹)").fill("4000");
    await form.getByLabel("First due date").fill(due(1));
    await form.getByLabel("Frequency").selectOption("monthly");
    await form.getByRole("button", { name: "Add plan" }).click();
    await page.getByText(/Team salaries.*Recurring/).waitFor();
    await page.getByRole("link", { name: "What-if simulator" }).click();
    await page.getByRole("button", { name: "Add temporary expense" }).click();
    await page.getByLabel("Temporary expense").fill("Equipment");
    await page.getByLabel("Due date").fill(due(2));
    await page.getByLabel("Amount (₹)").fill("9000");
    await page.getByRole("button", { name: "Run simulation" }).click();
    await page.getByRole("heading", { name: "What-if projection" }).waitFor();
    await page.getByText(/Closing balance change versus saved assumptions/).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "Forecast", exact: true }).click();
    await page.getByRole("button", { name: "Save forecast snapshot" }).click();
    await page.getByRole("heading", { name: /Snapshot saved/ }).waitFor();
    await page.getByRole("heading", { name: "Scenario comparison" }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("link", { name: "Expenses and income" }).click();
    await page.getByText(/Team salaries.*Recurring/).click();
    const status = page.getByRole("form", { name: "Update payment status for Team salaries" });
    await status.getByRole("button", { name: "Save payment status" }).click();
    await page.getByRole("heading", { name: "Recent payment status" }).waitFor();
  } finally { await browser.close(); }
}));
