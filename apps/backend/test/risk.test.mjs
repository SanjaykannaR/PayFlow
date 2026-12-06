import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { authorizeFixture, createApprovalReviewer, removeApprovalAccount } from "./approval-fixture.mjs";
import { calculateRisk, defaultThresholds } from "../dist/modules/risk/risk-engine.js";
import { RiskExplanationService, riskSignals, validateRiskSelections } from "../dist/modules/risk/risk-explanation.js";
import { RiskService } from "../dist/modules/risk/risk-service.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const invoiceFacts = (fields = {}) => ({ id: randomUUID(), number: "SYNTHETIC", dueDate: day(), totalPaise: "10000",
  balancePaise: "0", settledOn: null, disputed: false, ...fields });

test("risk weights, half-up boundaries, and insufficient history are explicit", () => {
  const missing = calculateRisk([], { eligiblePromises: 0, missedPromises: 0 }, day(), defaultThresholds).result;
  assert.deepEqual([missing.category, missing.score, missing.minimum, missing.maximum], ["insufficient", null, 0, 30]);
  assert.equal(missing.factors[0].normalizedBps, null);
  assert.equal(missing.factors[3].normalizedBps, 0);
  const history = invoiceFacts({ dueDate: day(-65), settledOn: day(-60), totalPaise: "1000" });
  const overdue = invoiceFacts({ dueDate: day(-100), balancePaise: "9000", totalPaise: "9000", disputed: true });
  const result = calculateRisk([history, overdue], { eligiblePromises: 1, missedPromises: 1 }, day(), defaultThresholds);
  assert.deepEqual(result.result.factors.map(({ weight }) => weight), [30, 25, 20, 15, 10]);
  assert.deepEqual(result.result.factors.map(({ normalizedBps }) => normalizedBps), [10000, 10000, 9000, 10000, 10000]);
  assert.equal(result.result.score, 98);
  assert.equal(result.invoiceResults[0].score, 100);
  assert.equal(result.result.category, "high");
  const thirtyFive = calculateRisk([history, invoiceFacts({ totalPaise: "3000", balancePaise: "1000" })],
    { eligiblePromises: 0, missedPromises: 0 }, day(), defaultThresholds).result;
  assert.equal(thirtyFive.score, 35);
  assert.equal(thirtyFive.category, "medium");
  const custom = calculateRisk([history, overdue], { eligiblePromises: 1, missedPromises: 1 }, day(),
    { revision: 1, mediumFrom: 30, highFrom: 99 });
  assert.equal(custom.result.category, "medium");
  const signals = riskSignals(missing);
  assert.equal(validateRiskSelections([{ factor: "late", action: "review_aging" }], signals), null);
  assert.equal(validateRiskSelections([{ factor: "late", action: "verify_history", score: 99 }], signals), null);
  assert.deepEqual(validateRiskSelections([{ factor: "late", action: "verify_history" }], signals),
    [{ factor: "late", action: "verify_history" }]);
});

async function request(path, status, { body, method = body === undefined ? "GET" : "POST", cookie, key, base = origin } = {}) {
  const response = await fetch(new URL(path, base), {
    method, headers: { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(key ? { "Idempotency-Key": key } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (status !== undefined) assert.equal(response.status, status, await response.clone().text());
  return response;
}

async function fixture(run) {
  assert.ok(process.env.DATABASE_URL, "Use a disposable PostgreSQL database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const email = "risk-" + suffix + "@example.test";
  const slugs = ["risk-" + suffix, "other-risk-" + suffix];
  try {
    const signup = await request("/api/auth/sign-up/email", 200, { body: { name: "Risk Owner", email, password: "Test-" + suffix } });
    const cookie = signup.headers.getSetCookie().map((value) => value.split(";")[0]).find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    const json = async (path, status = 200, options = {}) => (await request(path, status, { ...options, cookie })).json();
    const post = (path, body, status = 201, key) => json(path, status, { method: "POST", body, key });
    const [org, other] = await Promise.all(slugs.map((slug) => post("/api/auth/organization/create", { slug, name: slug }, 200)));
    const prefix = "/api/v1/orgs/" + org.id;
    const otherPrefix = "/api/v1/orgs/" + other.id;
    const customer = (name) => post(prefix + "/customers", { name });
    const invoice = async (owner, number, amountPaise, dueDate) => {
      const draft = await post(prefix + "/invoices", { customerId: owner.id, number, dueDate,
        items: [{ description: "Synthetic services", quantity: 1, unitPricePaise: amountPaise }] });
      return post(prefix + "/invoices/" + draft.id + "/issue", {}, 200);
    };
    const pay = (owner, item, paise, receivedOn) => post(prefix + "/payments/record", { customerId: owner.id, method: "cash",
      receivedOn, amountPaise: paise, allocations: [{ invoiceId: item.id, amountPaise: paise }] }, 201, randomUUID());
    const { rows: [member] } = await pool.query('select "userId" as id from payflow.member where "organizationId"=$1', [org.id]);
    const identity = { pool, trustedOrigins: [origin], auth: { api: { getSession: async () => ({ user: { id: member.id } }) } } };
    await run({ org, otherPrefix, prefix, json, post, cookie, pool, customer, invoice, pay, identity, actor: member.id });
  } finally {
    try {
      for (const table of ["audit_events", "dispute_history", "disputes", "payment_actions", "payment_allocations",
        "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id in (select id from payflow.organizations where slug=any($1))", [slugs]);
      }
      await pool.query("delete from payflow.organizations where slug=any($1)", [slugs]);
      await pool.query('delete from payflow."user" where email=$1', [email]);
    } finally { await pool.end(); }
  }
}

test("risk snapshots respond to financial events and daily aging, with isolated thresholds and AI output", async () => {
  await fixture(async ({ org, otherPrefix, prefix, json, post, pool, customer, invoice, pay, identity, actor }) => {
    const path = prefix + "/risk";
    const detail = (customer) => json(path + "/customers/" + customer.id);
    const assess = (customer) => post(path + "/customers/" + customer.id + "/assess", undefined, 200);
    const scheduler = new RiskService(identity);
    const [high, medium, low, unknown, rollover] = await Promise.all(
      ["High exposure", "Medium exposure", "Low exposure", "New customer", "UTC rollover"].map(customer));
    const history = await invoice(high, "HIGH-HISTORY", "1000", day(-65));
    await pay(high, history, "1000", day(-60));
    const open = await invoice(high, "HIGH-OVERDUE", "9000", day(-100));
    const mediumPast = await invoice(medium, "MEDIUM-HISTORY", "5000", day(-15));
    const mediumPayment = await pay(medium, mediumPast, "5000", day(-10));
    await invoice(medium, "MEDIUM-OPEN", "5000", day(10));
    const lowPast = await invoice(low, "LOW-HISTORY", "7000", day(-10));
    await pay(low, lowPast, "7000", day(-10));
    await invoice(rollover, "ROLL-DUE-TODAY", "2000", day());
    await post(prefix + "/customers/" + high.id + "/promises", { dueDate: day(-12), amountPaise: "6000" });
    await post(prefix + "/customers/" + rollover.id + "/promises", { dueDate: day(), amountPaise: "2000" });
    const dispute = await post(prefix + "/disputes", { invoiceId: open.id, reason: "Synthetic dispute" });

    await Promise.all([scheduler.runDue(), scheduler.runDue()]);
    const initial = await detail(high);
    assert.equal(initial.assessment.score, 98);
    assert.equal(initial.assessment.invoiceResults[0].score, 100);
    assert.equal(initial.records.disputes[0].history[0].status, "open");
    assert.equal(initial.records.promises[0].status, "missed");
    assert.equal(initial.timeline.items.length, 1);
    assert.equal((await assess(high)).assessment.id, initial.assessment.id);
    assert.equal((await detail(medium)).assessment.category, "medium");
    assert.equal((await detail(low)).assessment.score, 0);
    assert.equal((await detail(unknown)).assessment.category, "insufficient");
    const missing = (await detail(unknown)).assessment.id;
    await post(prefix + "/payments/record", { customerId: unknown.id, method: "cash", receivedOn: day(), amountPaise: "800" },
      201, randomUUID());
    assert.equal((await detail(unknown)).pending, true);
    await scheduler.runDue();
    assert.equal((await detail(unknown)).assessment.id, missing);
    assert.equal((await detail(unknown)).pending, false);
    const dashboard = await json(path + "/dashboard");
    assert.equal(dashboard.assessedCustomers, 5);
    assert.deepEqual(dashboard.distribution.find((item) => item.category === "high"),
      { category: "high", count: 1, outstandingPaise: "9000" });
    assert.equal(dashboard.invoices[0].id, open.id);
    assert.equal(dashboard.trends.at(-1).high, 1);
    await json(otherPrefix + "/risk/customers/" + high.id, 404);
    await json(path + "/customers/" + low.id + "/assessments/" + initial.assessment.id, 404);
    assert.equal((await json(otherPrefix + "/risk/dashboard")).assessedCustomers, 0);

    const firstRollover = await detail(rollover);
    assert.equal(firstRollover.assessment.behavior.eligiblePromises, 0);
    assert.equal(firstRollover.assessment.result.factors[1].normalizedBps, 0);
    await pool.query("update payflow.risk_schedules set due_at=now() where organization_id=$1 and customer_id=$2", [org.id, rollover.id]);
    await scheduler.runDue(day(1));
    const secondRollover = await detail(rollover);
    assert.equal(secondRollover.assessment.behavior.missedPromises, 1);
    assert.ok(secondRollover.assessment.result.factors[1].normalizedBps > 0);

    await post(prefix + "/disputes/" + dispute.id + "/transition", { status: "in_review", note: "Review started" }, 200);
    await post(prefix + "/disputes/" + dispute.id + "/transition", { status: "resolved", note: "Synthetic dispute resolved" }, 200);
    const reversal = await post(prefix + "/payments/" + mediumPayment.id + "/reverse", { reason: "Bank return" }, 202, randomUUID());
    const reviewer = await createApprovalReviewer(pool, org.id);
    try { assert.equal((await authorizeFixture(pool, prefix, reversal.approvalRequestId, reviewer)).status, "executed"); }
    finally { await removeApprovalAccount(pool, reviewer); }
    await scheduler.runDue();
    assert.equal((await detail(high)).assessment.score, 88);
    assert.equal((await detail(medium)).assessment.category, "insufficient");
    assert.equal((await json(path + "/dashboard")).changes.some((entry) => entry.customerId === high.id && entry.score === 88), true);
    const old = await json(path + "/customers/" + high.id + "/assessments/" + initial.assessment.id);
    assert.equal(old.score, 98);
    const historyPage = await json(path + "/customers/" + high.id + "?before=" + (await detail(high)).assessment.id);
    assert.equal(historyPage.timeline.items[0].id, old.id);

    const setThresholds = (mediumFrom, highFrom, status = 200) =>
      json(path + "/thresholds", status, { method: "PUT", body: { mediumFrom, highFrom } });
    await setThresholds(70, 70, 400);
    await pool.query('update payflow.member set role=$2 where "organizationId"=$1', [org.id, "member"]);
    await setThresholds(35, 95, 403);
    await post(path + "/customers/" + high.id + "/assess", undefined, 403);
    await detail(high);
    await pool.query('update payflow.member set role=$2 where "organizationId"=$1', [org.id, "owner"]);
    assert.equal((await setThresholds(35, 95)).revision, 1);
    await scheduler.runDue();
    const changed = (await detail(high)).assessment;
    assert.deepEqual([changed.category, changed.score, changed.thresholdRevision, changed.highFrom], ["medium", 88, 1, 95]);
    assert.equal((await json(otherPrefix + "/risk/dashboard")).thresholds.highFrom, 70);
    assert.equal((await pool.query("select actor_id from payflow.audit_events where organization_id=$1 and action='risk.thresholds_changed'",
      [org.id])).rows[0].actor_id, actor);

    const priorSecret = process.env.RISK_INSIGHTS_SECRET;
    process.env.RISK_INSIGHTS_SECRET = "synthetic-internal-risk-secret-never-used-externally";
    let requests = 0;
    try {
      const explain = new RiskExplanationService(identity, async (url, options) => {
        requests++;
        assert.equal(url.pathname, "/internal/risk/explanation");
        const request = JSON.parse(options.body);
        assert.deepEqual(Object.keys(request), ["signals"]);
        assert.ok(request.signals.every((signal) => Object.keys(signal).length === 3));
        assert.doesNotMatch(options.body, /High exposure|HIGH-OVERDUE|9000|88/);
        return Response.json({ selections: [{ factor: "overdue", action: "review_aging" }] });
      });
      await assert.rejects(explain.generate({ origin }, org.id, high.id, initial.assessment.id), { status: 409 });
      const explanation = await explain.generate({ origin }, org.id, high.id, changed.id);
      assert.equal(explanation.suggestions[0].factor, "overdue");
      await explain.generate({ origin }, org.id, high.id, changed.id);
      assert.equal(requests, 1);
      const after = await detail(high);
      assert.equal(after.assessment.score, 88);
      assert.equal(after.agent.report.suggestions[0].factor, "overdue");
    } finally {
      if (priorSecret === undefined) delete process.env.RISK_INSIGHTS_SECRET;
      else process.env.RISK_INSIGHTS_SECRET = priorSecret;
    }
  });
});

test("Risk Intelligence dashboard opens explainable assessments at mobile and desktop widths", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_RISK_BROWSER !== "1",
}, async () => {
  await fixture(async ({ org, prefix, post, cookie, customer, invoice }) => {
    const target = await customer("Synthetic Risk Browser Customer");
    await invoice(target, "BROWSER-RISK-1", "5000", day(-20));
    await post(prefix + "/risk/customers/" + target.id + "/assess", undefined, 200);
    await post("/api/auth/organization/set-active", { organizationId: org.id }, 200);
    const { chromium } = await import("playwright");
    const channel = process.env.PAYFLOW_TEST_BROWSER_CHANNEL;
    const browser = await chromium.launch(channel ? { channel } : {});
    const base = process.env.TEST_FRONTEND_URL;
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const separator = cookie.indexOf("=");
      await context.addCookies([{ url: base, name: cookie.slice(0, separator), value: cookie.slice(separator + 1), httpOnly: true }]);
      const page = await context.newPage();
      await page.goto(base + "/workspace/risk-intelligence");
      await page.getByRole("heading", { name: "Risk distribution" }).waitFor();
      await page.getByRole("link", { name: target.name, exact: true }).click();
      await page.getByRole("heading", { name: "Risk factor contributions" }).waitFor();
      await page.getByRole("region", { name: "Risk factor contributions" })
        .getByText("No fully cash-settled invoices are available.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Recalculate assessment" }).click();
      await page.getByText("Assessment refreshed.", { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 1440, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally { await browser.close(); }
  });
});
