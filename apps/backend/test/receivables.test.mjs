import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { authorizeFixture, createApprovalReviewer, removeApprovalAccount } from "./approval-fixture.mjs";
import { ApprovalService } from "../dist/modules/approvals/approval-service.js";
import { invoiceInput, taxComponents } from "../dist/modules/invoices/invoice-input.js";
import { paymentInput } from "../dist/modules/payments/payment-input.js";
import { canTransition } from "../dist/modules/disputes/disputes.service.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
const line = { description: "Machine parts", quantity: 3, unitPricePaise: "10001" };

async function call(path, status, { method = "GET", cookie, body, base = origin, headers = {} } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: { Origin: base, ...headers, ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (status !== undefined) assert.equal(response.status, status, await response.clone().text());
  return response;
}

async function fixture(run) {
  assert.ok(process.env.DATABASE_URL, "Use a disposable test database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const email = `receivables-${suffix}@example.test`;
  const slugs = [`first-${suffix}`, `second-${suffix}`];
  let reviewer;
  try {
    const registration = await call("/api/auth/sign-up/email", 200, {
      method: "POST", body: { email, name: "Test Receivables Owner", password: `Test-${suffix}` },
    });
    const cookie = registration.headers.getSetCookie().map((value) => value.split(";")[0])
      .find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    const organization = async (slug) => (await call("/api/auth/organization/create", 200, {
      method: "POST", cookie, body: { slug, name: slug },
    })).json();
    const first = await organization(slugs[0]);
    const second = await organization(slugs[1]);
    const prefix = `/api/v1/orgs/${first.id}`;
    const otherPrefix = `/api/v1/orgs/${second.id}`;
    const customer = async (path) => (await call(`${path}/customers`, 201, {
      method: "POST", cookie, body: { name: "Synthetic Customer" },
    })).json();
    const firstCustomer = await customer(prefix);
    const otherCustomer = await customer(otherPrefix);
    const getReviewer = async () => reviewer ??= await createApprovalReviewer(pool, first.id);
    await run({ pool, cookie, prefix, otherPrefix, firstCustomer, otherCustomer, getReviewer });
  } finally {
    try {
      for (const table of ["audit_events", "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals", "reminder_draft_history", "reminder_drafts", "collection_runs", "dispute_history", "disputes", "payment_evidence", "payment_actions", "payment_allocations", "payments",
        "invoice_items", "invoices", "customers"]) {
        await pool.query(`DELETE FROM payflow.${table} WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug = ANY($1))`, [slugs]);
      }
      await pool.query("DELETE FROM payflow.organizations WHERE slug = ANY($1)", [slugs]);
      await pool.query('DELETE FROM payflow."user" WHERE email = $1', [email]);
      await removeApprovalAccount(pool, reviewer);
    } finally {
      await pool.end();
    }
  }
}

test("invoice input uses exact paise and rejects invalid dates and fractional quantities", () => {
  const draft = { customerId: randomUUID(), number: "INV-1", dueDate: "2026-12-31", items: [line] };
  assert.equal(invoiceInput(draft).totalPaise, 30003n);
  assert.throws(() => invoiceInput({ ...draft, dueDate: "2026-02-30" }), { status: 400 });
  assert.throws(() => invoiceInput({ ...draft, items: [{ ...line, quantity: 1.5 }] }), { status: 400 });
  assert.throws(() => invoiceInput({ ...draft, items: [{ ...line, unitPricePaise: "999999999999999" }] }), { status: 400 });
  const gst = { ...draft, gstMode: "intra", items: [{ ...line, quantity: 1, unitPricePaise: "10", gstRateBps: 500 }] };
  assert.equal(invoiceInput(gst).taxPaise, 1n);
  assert.deepEqual(taxComponents(1n, "intra"), { igst: 0n, cgst: 0n, local: 1n });
  assert.throws(() => invoiceInput({ ...gst, gstMode: "none" }), { status: 400 });
  assert.throws(() => invoiceInput({ ...gst, items: [{ ...gst.items[0], discountPaise: "10" }] }), { status: 400 });
});

async function createInvoice(prefix, cookie, customerId, number, issued = true) {
  const endpoint = `${prefix}/invoices`;
  const created = await (await call(endpoint, 201, { method: "POST", cookie,
    body: { customerId, number, dueDate: "2026-12-31", items: [line] },
  })).json();
  if (issued) await call(`${endpoint}/${created.id}/issue`, 200, { method: "POST", cookie });
  return created.id;
}

async function launchChromium() {
  const { chromium } = await import("playwright");
  const channel = process.env.PAYFLOW_TEST_BROWSER_CHANNEL;
  return chromium.launch(channel ? { channel } : {});
}

test("enterprise invoice adjustments reconcile cash, credits and closure across the tenant ledger", async () => {
  await fixture(async ({ cookie, prefix, otherPrefix, firstCustomer, otherCustomer }) => {
    const today = new Date().toISOString().slice(0, 10);
    const endpoint = `${prefix}/invoices`;
    const post = (path, body, status = 201, headers) => call(path, status, { method: "POST", body, cookie, headers });
    const read = async (path) => (await call(path, 200, { cookie })).json();
    const body = { customerId: firstCustomer.id, dueDate: today, gstMode: "inter", notes: "Synthetic invoice for verification",
      items: [{ description: "Precision assembly", quantity: 2, unitPricePaise: "10001", discountPaise: "1", gstRateBps: 1800,
        kind: "service", taxCode: "9983" }] };
    const create = async (extra) => (await post(endpoint, { ...body, ...extra })).json();
    const [invoice, second] = await Promise.all([create(), create()]);
    assert.equal(new Set([invoice.number, second.number]).size, 2);
    assert.match(invoice.number, /^PF-\d{6}$/);
    assert.equal(invoice.totalPaise, "23601");
    assert.deepEqual(invoice.taxComponents, { igst: "3600", cgst: "0", local: "0" });
    await post(endpoint, { ...body, number: invoice.number.toLowerCase() }, 409);
    await post(`${otherPrefix}/invoices`, { ...body, number: invoice.number, customerId: otherCustomer.id });
    const csv = (rows) => ["invoiceKey,customerId,number,description,quantity,unitPricePaise,paymentTermsDays",
      ...rows.map((row) => `${row},30`)].join("\n");
    await post(`${endpoint}/import`, { csv: csv([`A,${firstCustomer.id},ATOMIC-A,Fixture,1,10`,
      `B,${firstCustomer.id},${invoice.number},Fixture,1,10`]) }, 409);
    assert.deepEqual((await read(`${endpoint}?q=ATOMIC-A`)).items, []);
    const imported = await (await post(`${endpoint}/import`, { csv: csv([`A,${firstCustomer.id},CSV-A,Fixture,1,10`,
      `A,${firstCustomer.id},CSV-A,"Fixture, second line",2,20`]) })).json();
    assert.equal(imported.imported, 1);
    assert.equal((await read(`${endpoint}/${imported.ids[0]}`)).totalPaise, "50");
    const automaticCsv = { csv: csv([`Auto,${firstCustomer.id},,Automatically numbered,1,10`]) };
    await post(`${endpoint}/import`, automaticCsv);
    await post(`${endpoint}/import`, automaticCsv, 409);
    const filter = `${endpoint}?q=Synthetic&status=draft&sort=balance&limit=1`;
    const firstPage = await read(filter);
    assert.ok(firstPage.nextCursor);
    const next = await read(`${filter}&after=${firstPage.nextCursor}`);
    assert.notEqual(next.items[0].id, firstPage.items[0].id);
    assert.equal((await read(`${otherPrefix}/invoices?q=CSV-A`)).items.length, 0);
    await call(`${endpoint}?sort=invalid`, 400, { cookie });
    const detail = `${endpoint}/${invoice.id}`;
    const secondDetail = `${endpoint}/${second.id}`;
    await post(`${detail}/issue`, undefined, 200);
    await post(`${secondDetail}/issue`, undefined, 200);
    const receipt = await (await post(`${prefix}/payments/record`, { receivedOn: today, amountPaise: "5500",
      allocations: [{ invoiceId: invoice.id, amountPaise: "5000" }, { invoiceId: second.id, amountPaise: "500" }] }, 201,
    { "Idempotency-Key": randomUUID() })).json();
    const history = await read(`${prefix}/payments?invoiceId=${invoice.id}`);
    assert.deepEqual(history.items.map(({ id, allocatedPaise, amountPaise }) => [id, allocatedPaise, amountPaise]), [[receipt.id, "5000", "5500"]]);
    assert.equal((await read(`${endpoint}?status=partially_paid`)).items.length, 2);
    assert.equal((await read(`${endpoint}?status=paid`)).items.length, 0);
    const credit = { amountPaise: "2000", taxPaise: "360", reason: "Service credit" };
    const key = { "Idempotency-Key": randomUUID() };
    const note = await (await post(`${detail}/credit-notes`, credit, 201, key)).json();
    assert.equal((await (await post(`${detail}/credit-notes`, credit, 201, key)).json()).id, note.id);
    await post(`${detail}/credit-notes`, { ...credit, reason: "Different" }, 409, key);
    await post(`${detail}/credit-notes`, { ...credit, amountPaise: "17000" }, 409, { "Idempotency-Key": randomUUID() });
    const credited = await read(detail);
    assert.equal(credited.balancePaise, "16601");
    assert.equal(credited.paymentStatus, "partially_paid");
    assert.equal(credited.creditPaise, "2000");
    const url = `${prefix}/analytics/overview?from=${today}&to=${today}`;
    assert.equal((await read(url)).metrics.outstanding.amountPaise, "39702");
    await post(`${detail}/close`, { status: "cancelled", reason: "Cannot cancel a paid allocation" }, 409);
    await post(`${detail}/close`, { status: "written_off", reason: "Approved write-off" }, 200);
    const result = await read(detail);
    assert.equal(result.status, "written_off");
    assert.equal(result.balancePaise, "0");
    assert.equal(result.writeOffPaise, "16601");
    assert.equal(result.paidPaise, "5000");
    assert.equal(result.risk, null);
    const metrics = (await read(url)).metrics;
    assert.equal(metrics.outstanding.amountPaise, "23101");
    assert.equal(metrics.collected, "5500");
    await post(`${prefix}/payments/record`, { receivedOn: today, amountPaise: "1", allocations: [{ invoiceId: invoice.id, amountPaise: "1" }] },
      409, { "Idempotency-Key": randomUUID() });
    const timeline = await read(`${detail}/activity?limit=2`);
    assert.deepEqual(timeline.items.map(({ action }) => action), ["invoice.written_off", "invoice.credit_added"]);
    assert.ok((await read(`${detail}/activity?after=${timeline.nextCursor}`)).items.some(({ action }) => action === "payment.recorded"));

    const pdf = await call(`${detail}/pdf?download=1`, 200, { cookie });
    assert.match(pdf.headers.get("content-disposition"), /^attachment/);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    const output = process.env.PAYFLOW_TEST_PDF_PATH;
    if (output) { await mkdir(dirname(output), { recursive: true }); await writeFile(output, bytes); }
    const form = new FormData();
    form.set("file", new Blob([bytes], { type: "application/pdf" }), "synthetic invoice.pdf");
    const attached = await fetch(origin + `${detail}/documents`, { method: "POST", headers: { Origin: origin, Cookie: cookie }, body: form });
    assert.equal(attached.status, 201, await attached.clone().text());
    const file = await attached.json();
    const download = await call(`${detail}/documents/${file.id}`, 200, { cookie });
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
    await call(`${otherPrefix}/invoices/${invoice.id}/documents/${file.id}`, 404, { cookie });
    await call(`${detail}/pdf`, 401);
    await call(`/api/v1/orgs/${randomUUID()}/invoices/${invoice.id}/close`, 403,
      { method: "POST", cookie, body: { status: "cancelled", reason: "Unauthorized fixture" } });

    const batchInvoice = imported.ids[0];
    await post(`${endpoint}/${batchInvoice}/issue`, undefined, 200);
    const concurrent = await Promise.all([
      call(`${endpoint}/${batchInvoice}/credit-notes`, undefined, { method: "POST", cookie,
        body: { amountPaise: "40", reason: "Concurrent synthetic credit" }, headers: { "Idempotency-Key": randomUUID() } }),
      call(`${prefix}/payments/record`, undefined, { method: "POST", cookie, headers: { "Idempotency-Key": randomUUID() },
        body: { receivedOn: today, amountPaise: "40", allocations: [{ invoiceId: batchInvoice, amountPaise: "40" }] } }),
    ]);
    assert.deepEqual(concurrent.map(({ status }) => status).sort(), [201, 409]);
    assert.equal((await read(`${endpoint}/${batchInvoice}`)).balancePaise, "10");

    const frontend = process.env.TEST_FRONTEND_URL;
    if (frontend && process.env.PAYFLOW_TEST_INVOICE_BROWSER === "1") {
      await call("/api/auth/organization/set-active", 200, { method: "POST", cookie, base: frontend,
        body: { organizationId: prefix.split("/").at(-1) } });
      const browser = await launchChromium();
      try {
        const context = await browser.newContext({ baseURL: frontend, viewport: { width: 1440, height: 900 } });
        const separator = cookie.indexOf("=");
        await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: frontend }]);
        const page = await context.newPage();
        await page.goto("/workspace/invoices");
        await page.getByRole("columnheader", { name: "Days overdue" }).waitFor();
        await page.getByRole("searchbox", { name: "Search" }).fill(invoice.number);
        await page.getByRole("button", { name: "Apply filters" }).click();
        await page.getByRole("link", { name: invoice.number, exact: true }).click();
        await page.getByRole("heading", { name: "Payment allocation history" }).waitFor();
        await page.getByRole("link", { name: "Download invoice PDF" }).waitFor();
        await page.setViewportSize({ width: 320, height: 800 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
      } finally { await browser.close(); }
    }
  });
});

test("invoice source verification is human-gated, and recurring schedules create one draft per occurrence", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix, firstCustomer }) => {
    const { createIdentity } = await import("../dist/modules/identity/auth.js");
    const { InvoiceExtraction, signReview, verifyReview } = await import("../dist/modules/invoices/invoice-extraction.js");
    const { invoiceFile } = await import("../dist/modules/invoices/invoice-records.js");
    const { InvoiceRecurrence, nextRunDate } = await import("../dist/modules/invoices/invoice-recurrence.js");
    const org = prefix.split("/").at(-1);
    const endpoint = `${prefix}/invoices`;
    const owner = { cookie, origin };
    const identity = createIdentity();
    const secret = "synthetic-invoice-transport-secret-for-tests";
    const previous = process.env.INVOICE_EXTRACTION_SECRET;
    process.env.INVOICE_EXTRACTION_SECRET = secret;
    try {
      const source = invoiceFile({ originalname: "synthetic.png", buffer: Buffer.from("89504e470d0a1a0a74657374", "hex") });
      const altered = invoiceFile({ originalname: "synthetic.png", buffer: Buffer.from("89504e470d0a1a0a31323334", "hex") });
      let requests = 0;
      const extract = new InvoiceExtraction(identity, async (url, request) => {
        requests++;
        assert.equal(url.pathname, "/internal/invoices/extract");
        assert.equal(request.headers.Authorization, `Bearer ${secret}`);
        assert.deepEqual(Buffer.from(request.body), source.content);
        return Response.json({ number: "UNVERIFIED", items: [] });
      });
      await assert.rejects(extract.extract(owner, org, source, "false"), { status: 400 });
      assert.equal(requests, 0);
      const review = await extract.extract(owner, org, source, "true");
      assert.equal(review.suggestions.number, "UNVERIFIED");
      assert.equal((await pool.query("select count(*)::int as count from payflow.invoices where organization_id=$1", [org])).rows[0].count, 0);
      const invoice = { customerId: firstCustomer.id, number: "VERIFIED", paymentTermsDays: 30, items: [line] };
      const submit = (file, data, organization = org) => extract.save(owner, organization, file,
        JSON.stringify({ proof: review.proof, invoice, ...data }));
      await assert.rejects(submit(source, { approved: false }), { status: 400 });
      await assert.rejects(submit(altered, { approved: true }), { status: 400 });
      await assert.rejects(submit(source, { approved: true }, otherPrefix.split("/").at(-1)), { status: 400 });
      const proofContext = { org, actorId: randomUUID(), sourceHash: source.sourceHash, runId: randomUUID(), expires: Date.now() - 1000 };
      assert.throws(() => verifyReview(signReview(proofContext, secret), proofContext, secret), { status: 400 });
      const saved = await submit(source, { approved: true });
      assert.equal(saved.number, "VERIFIED");
      assert.equal(saved.status, "draft");
      assert.equal(saved.documents.length, 1);
      await assert.rejects(submit(source, { approved: true, invoice: { ...invoice, number: "REPLAY" } }), { status: 409 });
      const audited = await pool.query(`select action from payflow.audit_events where organization_id=$1
        and action like 'invoice.extraction_%' order by created_at`, [org]);
      assert.deepEqual(audited.rows.map(({ action }) => action), ["invoice.extraction_started", "invoice.extraction_finished", "invoice.extraction_verified"]);

      const path = `${endpoint}/${saved.id}`;
      await call(`${path}/issue`, 200, { method: "POST", cookie });
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      await call(`${path}/recurrence`, 200, { method: "PUT", cookie, body: { active: true, frequencyMonths: 1, nextRunOn: tomorrow } });
      const recurrence = new InvoiceRecurrence(identity);
      await Promise.all([recurrence.runDue(tomorrow), recurrence.runDue(tomorrow)]);
      assert.equal(nextRunDate("2027-01-31", 1, 31), "2027-02-28");
      assert.equal(nextRunDate("2027-02-28", 1, 31), "2027-03-31");
      const { schedule } = await (await call(`${path}/recurrence`, 200, { cookie })).json();
      assert.ok(schedule.lastDraftId);
      assert.equal(schedule.lastRunOn, tomorrow);
      await call(`${path}/recurrence`, 409, { method: "PUT", cookie, body: { active: true, frequencyMonths: 1, nextRunOn: tomorrow } });
      const recurring = await (await call(`${endpoint}/${schedule.lastDraftId}`, 200, { cookie })).json();
      assert.equal(recurring.status, "draft");
      assert.equal(recurring.totalPaise, saved.totalPaise);
      assert.equal(recurring.documents.length, 0);
      assert.equal((await pool.query("select count(*)::int as count from payflow.invoices where organization_id=$1", [org])).rows[0].count, 2);
    } finally {
      if (previous === undefined) delete process.env.INVOICE_EXTRACTION_SECRET;
      else process.env.INVOICE_EXTRACTION_SECRET = previous;
      await identity.pool.end();
    }
  });
});

test("overview uses historical tenant records, provides drill-down and CSV, and audits internal insights", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix }) => {
    const org = prefix.split("/").at(-1);
    const date = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const period = { from: date(-10), to: date(-1) };
    const query = new URLSearchParams(period).toString();
    const recipient = "overview-customer@example.test";
    const customer = await (await call(`${prefix}/customers`, 201, { method: "POST", cookie,
      body: { name: "Synthetic Overview Customer", email: recipient },
    })).json();
    const overdue = await createInvoice(prefix, cookie, customer.id, "OVERVIEW-OVERDUE");
    const settled = await createInvoice(prefix, cookie, customer.id, "OVERVIEW-SETTLED");
    const upcoming = await createInvoice(prefix, cookie, customer.id, "OVERVIEW-UPCOMING");
    await createInvoice(prefix, cookie, customer.id, "OVERVIEW-DRAFT", false);
    async function setDates(id, issued, due) {
      await pool.query(`UPDATE payflow.invoices SET issued_at=($1::date::timestamp at time zone 'UTC'), due_date=$2
        WHERE organization_id=$3 AND id=$4`, [date(issued), date(due), org, id]);
    }
    await setDates(overdue, -17, -70);
    await setDates(settled, -17, -6);
    await setDates(upcoming, -5, 5);
    const pay = async (day, allocations) => (await (await call(`${prefix}/payments/record`, 201, {
      cookie, method: "POST", headers: { "Idempotency-Key": randomUUID() },
      body: { receivedOn: date(day), amountPaise: String(allocations.reduce((sum, item) => sum + Number(item.amountPaise), 0)), allocations },
    })).json());
    await pay(-13, [{ invoiceId: overdue, amountPaise: "4000" }]);
    const receipt = await pay(-4, [{ invoiceId: overdue, amountPaise: "5000" }, { invoiceId: settled, amountPaise: "30003" }]);
    await pay(0, [{ invoiceId: overdue, amountPaise: "1000" }]);

    const dispute = await (await call(`${prefix}/disputes`, 201, { cookie, method: "POST",
      body: { invoiceId: overdue, reason: "Synthetic billing question" } })).json();
    await call(`${prefix}/disputes/${dispute.id}/transition`, 200,
      { cookie, method: "POST", body: { status: "rejected", note: "Closed after the reporting date" } });
    await pool.query(`UPDATE payflow.dispute_history SET created_at=($1::date::timestamp at time zone 'UTC')
      WHERE organization_id=$2 AND dispute_id=$3 AND sequence=1`, [date(-3), org, dispute.id]);

    const runId = randomUUID();
    await pool.query(`INSERT INTO payflow.collection_runs
      (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at,created_at)
      SELECT $1,$2,$3,"userId",$4,now(),now(),($5::date::timestamp at time zone 'UTC')
      FROM payflow.member WHERE "organizationId"=$1`, [org, runId, upcoming, randomBytes(32).toString("hex"), date(-3)]);
    await pool.query(`INSERT INTO payflow.reminder_drafts (organization_id,run_id,recipient,subject,body,created_at)
      VALUES ($1,$2,$3,'Private synthetic subject','Private synthetic body',($4::date::timestamp at time zone 'UTC'))`,
    [org, runId, recipient, date(-3)]);

    const endpoint = `${prefix}/analytics/overview`;
    await call(endpoint, 401);
    await call(`/api/v1/orgs/${randomUUID()}/analytics/overview`, 403, { cookie });
    await call(`${endpoint}?from=${period.from}`, 400, { cookie });
    await call(`${endpoint}/details?view=unrecognized`, 400, { cookie });
    const read = async (path, range = query) => (await call(`${path}?${range}`, 200, { cookie })).json();
    const report = await read(endpoint);
    assert.deepEqual(report.metrics, {
      outstanding: { amountPaise: "51006", count: 2 }, overdue: { amountPaise: "21003", count: 1 },
      disputed: { amountPaise: "20003", count: 1 }, dueSoon: { amountPaise: "30003", count: 1 },
      collected: "35003", highRisk: 1, efficiencyBps: 10000, paymentDaysHundredths: 1300,
    });
    assert.equal(report.previousMetrics.collected, "4000");
    assert.equal(report.previousMetrics.disputed.amountPaise, "0");
    assert.deepEqual(report.forecast.windows.map((window) => window.amountPaise), Array(4).fill("31003"));
    assert.equal(report.operations.pendingApprovals, 1);
    assert.deepEqual(report.operations.runs.map(({ id, status }) => [id, status]), [[runId, "drafted"]]);
    assert.doesNotMatch(JSON.stringify(report), /Private synthetic|overview-customer@example\.test/);
    assert.equal((await read(`${otherPrefix}/analytics/overview`)).metrics.outstanding.count, 0);
    const payments = await read(`${endpoint}/details`, `${query}&view=collected`);
    assert.deepEqual(payments.items.map(({ id, amountPaise }) => [id, amountPaise]), [[receipt.id, "35003"]]);
    assert.equal((await read(`${endpoint}/details`, `${query}&view=disputed`)).items[0].invoiceId, overdue);
    const csv = await call(`${endpoint}.csv?${query}`, 200, { cookie });
    assert.match(csv.headers.get("content-disposition"), /attachment/);
    assert.match(await csv.text(), /Collected,INR paise,35003,4000/);

    const { createIdentity } = await import("../dist/modules/identity/auth.js");
    const { OverviewInsightService } = await import("../dist/modules/analytics/overview-insights.js");
    const identity = createIdentity();
    const oldSecret = process.env.OVERVIEW_INSIGHTS_SECRET;
    process.env.OVERVIEW_INSIGHTS_SECRET = "synthetic-insights-transport-secret-for-tests";
    try {
      const headers = { cookie, origin };
      let calls = 0;
      const generate = async (url, request) => {
        calls++;
        assert.equal(url.pathname, "/internal/analytics/insights");
        assert.deepEqual(Object.keys(JSON.parse(request.body)), ["signals"]);
        assert.doesNotMatch(request.body, /Synthetic Overview Customer|OVERVIEW-|@example.test/);
        return Response.json({ suggestions: [{ topic: "overdue", summary: "Review the largest overdue balances." }] });
      };
      const insights = new OverviewInsightService(identity, generate);
      const result = await insights.generate(headers, org, period);
      assert.equal(result.suggestions[0].topic, "overdue");
      assert.equal((await insights.generate(headers, org, period)).suggestions[0].topic, "overdue");
      assert.equal(calls, 1);
      assert.equal((await read(endpoint)).insights.report.suggestions[0].summary, "Review the largest overdue balances.");
      const audit = await pool.query(`SELECT action FROM payflow.audit_events
        WHERE organization_id=$1 AND action LIKE 'analytics.insights.%' ORDER BY action`, [org]);
      assert.deepEqual(audit.rows.map(({ action }) => action), ["analytics.insights.completed", "analytics.insights.started"]);
      await assert.rejects(insights.generate(headers, org, { ...period, from: date(-9) }), { status: 429 });
      await pool.query(`UPDATE payflow.audit_events SET created_at=now() - interval '61 seconds'
        WHERE organization_id=$1 AND action='analytics.insights.started'`, [org]);
      const setRole = (role) => pool.query('UPDATE payflow.member SET role=$1 WHERE "organizationId"=$2', [role, org]);
      const revoked = new OverviewInsightService(identity, async (...args) => {
        await setRole("member");
        return generate(...args);
      });
      await assert.rejects(revoked.generate(headers, org, { ...period, from: date(-9) }), { status: 403 });
      const terminal = await pool.query(`SELECT count(*)::int as count FROM payflow.audit_events
        WHERE organization_id=$1 AND action='analytics.insights.completed'`, [org]);
      assert.equal(terminal.rows[0].count, 2);
      await setRole("owner");
    } finally {
      if (oldSecret === undefined) delete process.env.OVERVIEW_INSIGHTS_SECRET;
      else process.env.OVERVIEW_INSIGHTS_SECRET = oldSecret;
      await identity.pool.end();
    }

    const frontend = process.env.TEST_FRONTEND_URL;
    if (frontend) {
      await call("/api/auth/organization/set-active", 200, { cookie, method: "POST", body: { organizationId: org } });
      const overview = await call(`/workspace?${query}`, 200, { cookie, base: frontend });
      const overviewHtml = await overview.text();
      assert.ok(overviewHtml.includes("AI Financial Insights"));
      assert.match(overviewHtml, /href="\/workspace\/cash-flow\?days=90"/);
      const details = await call(`/workspace/overview/details?${query}&view=overdue`, 200, { cookie, base: frontend });
      assert.ok((await details.text()).includes("OVERVIEW-OVERDUE"));
      const exported = await call(`/workspace/overview/export?${query}`, 200, { cookie, base: frontend });
      assert.match(exported.headers.get("content-disposition"), /attachment/);
    }
    if (frontend && process.env.PAYFLOW_TEST_OVERVIEW_BROWSER === "1") {
      const browser = await launchChromium();
      try {
        const context = await browser.newContext({ baseURL: frontend, viewport: { width: 1440, height: 900 } });
        const separator = cookie.indexOf("=");
        await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: frontend, httpOnly: true }]);
        const page = await context.newPage();
        await page.goto("/workspace");
        await page.getByLabel("From", { exact: true }).fill(period.from);
        await page.getByLabel("To", { exact: true }).fill(period.to);
        await page.getByRole("button", { name: "Apply dates" }).click();
        const collected = page.getByRole("link", { name: "Total collected", exact: true });
        await collected.getByText("₹350.03", { exact: true }).waitFor();
        await collected.click();
        await page.getByRole("heading", { name: "Payments received" }).waitFor();
        await page.getByText("₹350.03", { exact: true }).waitFor();
        await page.getByRole("link", { name: "Back to Overview" }).click();
        await page.locator("#expected-inflows").getByRole("link", { name: /90 days/ }).click();
        await page.getByRole("heading", { name: "Projected gross inflows within 90 days" }).waitFor();
        await page.getByRole("link", { name: "Back to Overview" }).click();
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
        assert.match(download.suggestedFilename(), /^payflow-overview/);
        for (const width of [820, 390, 320]) {
          await page.setViewportSize({ width, height: 780 });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `Overview overflows at ${width}px`);
        }
        await page.getByRole("button", { name: "Refresh" }).click();
        await page.getByRole("link", { name: "Total collected", exact: true }).waitFor();
      } finally {
        await browser.close();
      }
    }
    await pool.query('UPDATE payflow.member SET role=$1 WHERE "organizationId"=$2', ["member", org]);
    const memberReport = await read(endpoint);
    assert.equal(memberReport.operations, null);
    assert.equal(memberReport.insights, null);
    await call(`${endpoint}/insights`, 403, { cookie, method: "POST", body: period });
  });
});

test("live Groq release demo issues an invoice, records a partial payment, and delivers one approved reminder", {
  skip: process.env.PAYFLOW_TEST_LIVE_GROQ !== "1", timeout: 180_000,
}, async () => {
  const frontend = process.env.TEST_FRONTEND_URL;
  const mailpitOrigin = process.env.TEST_MAILPIT_URL;
  for (const url of [origin, frontend, mailpitOrigin]) {
    assert.ok(url && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname),
      "Run the release demo against loopback services with a disposable database and Mailpit");
  }
  await fixture(async ({ pool, cookie, prefix }) => {
    const recipient = `release-${randomUUID()}@example.test`;
    const customer = await (await call(`${prefix}/customers`, 201, { method: "POST", cookie,
      body: { name: "Synthetic Machine Parts", email: recipient } })).json();
    const invoiceId = await createInvoice(prefix, cookie, customer.id, "LIVE-GROQ-1");
    const invoicePath = `${prefix}/invoices/${invoiceId}`;
    const analytics = async () => (await (await call(`${prefix}/analytics/receivables`, 200, { cookie })).json()).totals.outstanding;
    assert.deepEqual(await analytics(), { amountPaise: "30003", count: 1 });
    await call(`${prefix}/payments/record`, 201, { method: "POST", cookie,
      headers: { "Idempotency-Key": randomUUID() }, body: { receivedOn: new Date().toISOString().slice(0, 10), amountPaise: "10000",
        allocations: [{ invoiceId, amountPaise: "10000" }] } });
    const invoice = await (await call(invoicePath, 200, { cookie })).json();
    assert.equal(invoice.balancePaise, "20003");
    assert.deepEqual(await analytics(), { amountPaise: "20003", count: 1 });

    const headers = { "Idempotency-Key": randomUUID() };
    const submission = { method: "POST", cookie, headers, body: { invoiceId } };
    const { runId } = await (await call(`${prefix}/collection-runs`, 202, submission)).json();
    const status = await (await call(`${prefix}/collection-runs/${runId}`, 200, { cookie })).json();
    assert.equal(status.status, "drafted");
    assert.equal(status.invoiceId, invoiceId);
    assert.ok(status.draftId);
    assert.equal(typeof status.promptTokens, "number");
    assert.equal(typeof status.completionTokens, "number");
    const orgId = prefix.split("/").at(-1);
    const { rows } = await pool.query(`SELECT id, recipient, subject, body, revision FROM payflow.reminder_drafts
      WHERE organization_id = $1 AND run_id = $2`, [orgId, runId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, status.draftId);
    assert.equal(rows[0].recipient, recipient);
    assert.equal(rows[0].revision, 1);
    assert.ok(rows[0].subject.trim());
    assert.ok(rows[0].body.trim());
    const requested = await (await call(`${prefix}/reminder-drafts/${status.draftId}`, 200, { cookie })).json();
    assert.ok(requested.approvalRequestedAt);
    const generated = await (await call(`${prefix}/collection-runs/${runId}/history?limit=100`, 200, { cookie })).json();
    assert.ok(generated.items.some((event) => event.action === "collections.risk_read"));
    assert.ok(generated.items.some((event) => event.action === "collections.approval_requested"));
    const replay = await (await call(`${prefix}/collection-runs`, 202, submission)).json();
    assert.equal(replay.runId, runId);

    const mailpit = new URL("/api/v1/search", mailpitOrigin);
    mailpit.searchParams.set("query", `to:${recipient}`);
    async function inbox() {
      const response = await fetch(mailpit);
      assert.equal(response.status, 200);
      return (await response.json()).messages ?? [];
    }
    assert.equal((await inbox()).length, 0);
    await call(`/api/auth/organization/set-active`, 200, { method: "POST", cookie, body: { organizationId: orgId } });
    const browser = await launchChromium();
    try {
      const context = await browser.newContext({ baseURL: frontend, viewport: { width: 1440, height: 900 } });
      const separator = cookie.indexOf("=");
      await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: frontend, httpOnly: true }]);
      const page = await context.newPage();
      await page.goto("/workspace");
      await page.getByRole("heading", { name: "Receivables Overview" }).waitFor();
      const outstanding = page.locator('[data-tone="outstanding"]');
      await outstanding.getByText("₹200.03", { exact: true }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      const workspace = `/workspace/invoices?invoice=${invoiceId}`;
      await page.goto(workspace);
      await page.getByText(recipient, { exact: false }).first().waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        "The mobile invoice page must fit its viewport");
      await page.getByRole("link", { name: "Open approval request" }).click();
      const approvalPath = `${prefix}/approval-requests/${requested.approvalRequestId}`;
      await page.getByLabel("Decision").selectOption("approve");
      const [approved] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === approvalPath + "/decision"),
        page.getByRole("button", { name: "Approve and queue" }).click(),
      ]);
      assert.equal(approved.status(), 200);
      assert.equal((await approved.json()).status, "approved");
      let approval;
      for (let attempt = 0; attempt < 64; attempt++) {
        approval = await (await call(approvalPath, 200, { cookie })).json();
        if (!["approved", "executing"].includes(approval.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.equal(approval.status, "executed", approval.outcome);
      const messages = await inbox();
      assert.equal(messages.length, 1);
      assert.equal(messages[0].Subject, rows[0].subject);
      const message = await fetch(new URL(`/api/v1/message/${messages[0].ID}`, mailpitOrigin));
      assert.equal(message.status, 200);
      const normalizeMailBody = (value) => value.replace(/\r\n/g, "\n").trim();
      assert.equal(normalizeMailBody((await message.json()).Text), normalizeMailBody(rows[0].body));
      await page.reload();
      await page.getByText("Email accepted for delivery", { exact: true }).first().waitFor();
    } finally { await browser.close(); }
  });
});

test("reminder approvals bind the recipient and revision and reject stale or ineligible drafts", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix }) => {
    const recipient = "billing@example.test";
    const customer = await (await call(`${prefix}/customers`, 201, { method: "POST", cookie,
      body: { name: "Synthetic Customer", email: recipient } })).json();
    const invoiceId = await createInvoice(prefix, cookie, customer.id, "APPROVAL-1");
    const orgId = prefix.split("/").at(-1);
    const runId = randomUUID();
    const draftId = randomUUID();
    await pool.query(`INSERT INTO payflow.collection_runs
      (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at)
      SELECT $1,$2,$3,"userId",$4,now(),now() FROM payflow.member WHERE "organizationId"=$1`,
    [orgId, runId, invoiceId, randomBytes(32).toString("hex")]);
    await pool.query(`INSERT INTO payflow.reminder_drafts (organization_id,id,run_id,recipient,subject,body)
      VALUES ($1,$2,$3,$4,'Payment reminder','Please review your outstanding invoice.')`, [orgId, draftId, runId, recipient]);
    const path = `${prefix}/reminder-drafts/${draftId}`;
    const pending = async (tenant = prefix) => (await (await call(`${tenant}/reminder-drafts/pending-count`, 200, { cookie })).json()).count;
    const overdue = async (tenant = prefix) => (await (await call(`${tenant}/analytics/overdue-count`, 200, { cookie })).json()).count;
    await pool.query("UPDATE payflow.invoices SET due_date='2000-01-01' WHERE organization_id=$1 AND id=$2", [orgId, invoiceId]);
    assert.equal(await overdue(), 1);
    assert.equal(await overdue(otherPrefix), 0);
    assert.equal(await pending(), 1);
    assert.equal(await pending(otherPrefix), 0);
    await call(`${prefix}/reminder-drafts/pending-count`, 401);
    const detail = async () => (await call(path, 200, { cookie })).json();
    const approve = async (revision, status = 200) =>
      (await call(`${path}/approve`, status, { method: "POST", cookie, body: { revision } })).json();
    const revise = async (revision, subject) => (await call(path, 200, { method: "PATCH", cookie,
      body: { revision, subject, body: "Please review your outstanding invoice." } })).json();

    await call(path, 401);
    await call(`${otherPrefix}/reminder-drafts/${draftId}`, 404, { cookie });
    const list = await (await call(`${prefix}/reminder-drafts?invoiceId=${invoiceId}`, 200, { cookie })).json();
    assert.equal(list.items.length, 1);
    assert.equal(list.items[0].id, draftId);
    if (process.env.TEST_FRONTEND_URL) {
      await call("/api/auth/organization/set-active", 200, { method: "POST", cookie, body: { organizationId: orgId } });
      const workspace = await call(`/workspace/invoices?invoice=${invoiceId}`, 200,
        { cookie, base: process.env.TEST_FRONTEND_URL });
      const html = await workspace.text();
      assert.match(html, /Payment reminders/);
      assert.match(html, /billing@example\.test/);
      assert.match(html, /Approve revision/);
      const text = html.replaceAll("<!-- -->", "");
      assert.ok(text.includes("2 items to review"), "Expected an overdue invoice and a pending approval");
      assert.ok(text.includes("1 pending approval"), "Expected an accessible pending approvals badge");
    }
    const [first, replay] = await Promise.all([approve(1), approve(1)]);
    assert.deepEqual(first, replay);
    assert.equal((await detail()).status, "approved");
    assert.equal(await pending(), 0);
    const revised = await revise(1, "Updated reminder");
    assert.equal(revised.revision, 2);
    assert.equal(revised.status, "draft");
    assert.equal(await pending(), 1);
    await approve(1, 409);
    const second = await approve(2);
    assert.notEqual(second.approvalId, first.approvalId);

    const updateEmail = (email) => call(`${prefix}/customers/${customer.id}`, 200,
      { method: "PATCH", cookie, body: { email } });
    const replacement = `replacement-${randomUUID()}@example.test`;
    await updateEmail(replacement);
    assert.equal((await detail()).status, "needs_revision");
    await approve(2, 409);
    await updateEmail(recipient);
    await approve(2, 409);
    await updateEmail(replacement);
    const refreshed = await revise(2, "Updated reminder");
    assert.equal(refreshed.revision, 3);
    assert.equal(refreshed.recipient, replacement);
    assert.equal(await pending(), 1);
    const dispute = await (await call(`${prefix}/disputes`, 201, { method: "POST", cookie,
      body: { invoiceId, reason: "Synthetic dispute" } })).json();
    assert.equal(await pending(), 0);
    await approve(3, 409);
    await call(`${prefix}/disputes/${dispute.id}/transition`, 200, { method: "POST", cookie,
      body: { status: "rejected", note: "Synthetic test resolution" } });
    assert.equal(await pending(), 0);
    await approve(3, 409);
    const freshRunId = randomUUID();
    const freshDraftId = randomUUID();
    await pool.query(`INSERT INTO payflow.collection_runs
      (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at)
      SELECT $1,$2,$3,"userId",$4,now(),now() FROM payflow.member WHERE "organizationId"=$1`,
    [orgId, freshRunId, invoiceId, randomBytes(32).toString("hex")]);
    await pool.query(`INSERT INTO payflow.reminder_drafts (organization_id,id,run_id,recipient,subject,body)
      VALUES ($1,$2,$3,$4,$5,$6)`,
    [orgId, freshDraftId, freshRunId, refreshed.recipient, refreshed.subject, refreshed.body]);
    const freshPath = `${prefix}/reminder-drafts/${freshDraftId}`;
    const third = await (await call(`${freshPath}/approve`, 200, { method: "POST", cookie,
      body: { revision: 1 } })).json();
    assert.equal(await pending(), 0);
    const { rows } = await pool.query(`SELECT recipient,subject,body,revision,actor_id,invalidated_at
      FROM payflow.reminder_approvals WHERE organization_id=$1 AND draft_id=$2 ORDER BY revision`, [orgId, draftId]);
    assert.equal(rows.length, 2);
    assert.ok(rows[0].invalidated_at && rows[1].invalidated_at);
    assert.ok(third.approvalId);
    const audit = await pool.query(`SELECT metadata FROM payflow.audit_events
      WHERE organization_id=$1 AND resource_id=$2 AND action='collections.draft_approved'`, [orgId, draftId]);
    assert.equal(audit.rowCount, 2);
    assert.ok(audit.rows.every(({ metadata }) => Object.keys(metadata).length === 2));

    if (process.env.REDIS_URL && process.env.TEST_MAILPIT_URL) {
      const mailpit = new URL("/api/v1/search", process.env.TEST_MAILPIT_URL);
      mailpit.searchParams.set("query", `to:${replacement}`);
      const inbox = async () => {
        const response = await fetch(mailpit);
        assert.equal(response.status, 200);
        return (await response.json()).messages ?? [];
      };
      assert.equal((await inbox()).length, 0);
      const submission = { method: "POST", cookie, body: { approvalId: third.approvalId },
        headers: { "Idempotency-Key": randomUUID() } };
      const { deliveryId } = await (await call(`${freshPath}/send`, 202, submission)).json();
      assert.deepEqual(await (await call(`${freshPath}/send`, 202, submission)).json(), { deliveryId });
      await call(`${otherPrefix}/reminder-deliveries/${deliveryId}`, 404, { cookie });
      const deliveryPath = `${prefix}/reminder-deliveries/${deliveryId}`;
      let delivery;
      for (let attempt = 0; attempt < 40; attempt++) {
        delivery = await (await call(deliveryPath, 200, { cookie })).json();
        if (!["queued", "sending"].includes(delivery.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.equal(delivery.status, "sent");
      assert.ok(delivery.messageId);
      const messages = await inbox();
      assert.equal(messages.length, 1);
      assert.equal(messages[0].Subject, refreshed.subject);
      const mail = await fetch(new URL(`/api/v1/message/${messages[0].ID}`, mailpit));
      assert.equal(mail.status, 200);
      assert.equal((await mail.json()).Text.trim(), refreshed.body);
      const history = await (await call(`${prefix}/collection-runs/${freshRunId}/history?limit=100`, 200, { cookie })).json();
      assert.ok(history.items.some((event) => event.action === "collections.delivery_sent"));
      const priorHistory = await (await call(`${prefix}/collection-runs/${runId}/history?limit=100`, 200, { cookie })).json();
      assert.ok(priorHistory.items.some((event) => event.action === "collections.approval_invalidated"));
      assert.doesNotMatch(JSON.stringify(history), /@example\.test/);
    }
    await pool.query("UPDATE payflow.invoices SET balance_paise=0 WHERE organization_id=$1 AND id=$2", [orgId, invoiceId]);
    assert.equal(await overdue(), 0);
    await call(`${freshPath}/approve`, 409, { method: "POST", cookie, body: { revision: 1 } });
    await pool.query(`UPDATE payflow.member SET role='member' WHERE "organizationId"=$1`, [orgId]);
    await call(path, 403, { cookie });
    await call(`${freshPath}/approve`, 403, { method: "POST", cookie, body: { revision: 1 } });
  });
});

test("payment input canonicalizes allocation order and rejects invalid allocations", () => {
  const allocations = [100n, 200n].map((part) => ({ invoiceId: randomUUID(), amountPaise: String(part) }));
  const body = { receivedOn: "2026-12-01", amountPaise: "300", allocations };
  const key = randomUUID();
  assert.equal(paymentInput(body, key).requestHash,
    paymentInput({ ...body, allocations: [...allocations].reverse() }, key).requestHash);
  assert.throws(() => paymentInput({ ...body, amountPaise: "301" }, key), { status: 400 });
  assert.throws(() => paymentInput({ ...body, allocations: [allocations[0], allocations[0]] }, key), { status: 400 });
  assert.throws(() => paymentInput(body, undefined), { status: 400 });
});

test("payments register, apply credit, preserve corrections, and invalidate settled reminders", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix, firstCustomer, otherCustomer, getReviewer }) => {
    const org = prefix.split("/").at(-1);
    const date = new Date().toISOString().slice(0, 10);
    const endpoint = prefix + "/payments";
    const bill = await createInvoice(prefix, cookie, firstCustomer.id, "CREDIT-1");
    const second = await createInvoice(prefix, cookie, firstCustomer.id, "CREDIT-2");
    const foreign = await createInvoice(otherPrefix, cookie, otherCustomer.id, "FOREIGN");
    const invoice = async (id) => (await call(prefix + "/invoices/" + id, 200, { cookie })).json();
    const dashboard = async () => (await call(endpoint + "/dashboard", 200, { cookie })).json();
    const submit = (path, body, status, key = randomUUID(), base = origin) =>
      call(path, status, { method: "POST", cookie, body, base, headers: { "Idempotency-Key": key } });
    const allocation = (invoiceId, amountPaise) => ({ invoiceId, amountPaise });
    const draftId = randomUUID();
    const runId = randomUUID();
    const recipient = "payments-reminder@example.test";
    await call(prefix + "/customers/" + firstCustomer.id, 200, { method: "PATCH", cookie, body: { email: recipient } });
    await pool.query(`insert into payflow.collection_runs
      (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at)
      select $1,$2,$3,"userId",$4,now(),now() from payflow.member where "organizationId"=$1`,
    [org, runId, bill, randomBytes(32).toString("hex")]);
    await pool.query(`insert into payflow.reminder_drafts (organization_id,id,run_id,recipient,subject,body)
      values ($1,$2,$3,$4,'Synthetic reminder','Synthetic invoice reminder')`, [org, draftId, runId, recipient]);
    const reminder = prefix + "/reminder-drafts/" + draftId;
    const { approvalId } = await (await submit(reminder + "/approve", { revision: 1 }, 200)).json();

    const record = { customerId: firstCustomer.id, receivedOn: date, amountPaise: "40003", method: "upi",
      transactionReference: "UTR-Credit-982", allocations: [allocation(second, "1000"), allocation(bill, "10000")] };
    await submit(endpoint + "/record", { ...record, transactionReference: "" }, 400);
    await submit(endpoint + "/record", { ...record, allocations: [allocation(foreign, "1")] }, 404);
    const recordKey = randomUUID();
    const [original, replay] = await Promise.all([
      submit(endpoint + "/record", record, 201, recordKey).then((res) => res.json()),
      submit(endpoint + "/record", { ...record, allocations: record.allocations.toReversed() }, 201, recordKey).then((res) => res.json()),
    ]);
    assert.equal(original.id, replay.id);
    const detail = endpoint + "/" + original.id;
    assert.equal(original.status, "partially_allocated");
    assert.equal(original.unallocatedPaise, "29003");
    assert.equal(original.recordedBy, "Test Receivables Owner");
    assert.equal((await invoice(bill)).balancePaise, "20003");
    await submit(endpoint + "/record", { ...record, transactionReference: "utr-credit-982" }, 409);
    await submit(endpoint + "/record", { ...record, amountPaise: "40004" }, 409, recordKey);
    await call(otherPrefix + "/payments/" + original.id, 404, { cookie });
    await call(detail, 401);
    const summary = await dashboard();
    assert.equal(summary.totalPaise, "40003");
    assert.equal(summary.thisMonthPaise, "40003");
    assert.equal(summary.partialInvoices, 2);
    assert.deepEqual(summary.methods, [{ method: "upi", amountPaise: "40003", count: 1 }]);
    assert.equal(summary.months.length, 12);
    assert.equal(summary.months.at(-1).amountPaise, "40003");

    const applyKey = randomUUID();
    const apply = { allocations: [allocation(bill, "20003")] };
    const [applied, appliedReplay] = await Promise.all([
      submit(detail + "/allocate", apply, 200, applyKey).then((res) => res.json()),
      submit(detail + "/allocate", apply, 200, applyKey).then((res) => res.json()),
    ]);
    assert.equal(applied.unallocatedPaise, "9000");
    assert.equal(appliedReplay.allocations.length, 3);
    assert.equal((await invoice(bill)).balancePaise, "0");
    assert.equal((await (await call(reminder, 200, { cookie })).json()).status, "settled");
    await submit(reminder + "/send", { approvalId }, 409);
    const competing = { allocations: [allocation(second, "9000")] };
    const race = await Promise.all([submit(detail + "/allocate", competing), submit(detail + "/allocate", competing)]);
    assert.deepEqual(race.map((item) => item.status).sort(), [200, 409]);
    assert.equal((await invoice(second)).balancePaise, "20003");

    const additional = await (await submit(endpoint + "/record", {
      customerId: firstCustomer.id, receivedOn: date, amountPaise: "99", method: "cash",
    }, 201)).json();
    assert.equal(additional.status, "unallocated");
    assert.equal((await dashboard()).unallocatedPaise, "99");
    const filtered = await (await call(endpoint + "?method=upi&q=CREDIT-1&status=allocated&sort=amount_desc", 200, { cookie })).json();
    assert.deepEqual(filtered.items.map((item) => item.id), [original.id]);
    const firstPage = await (await call(endpoint + "?limit=1&sort=amount_desc", 200, { cookie })).json();
    const nextPage = await (await call(endpoint + "?limit=1&sort=amount_desc&after=" + firstPage.nextCursor, 200, { cookie })).json();
    assert.equal(firstPage.items[0].id, original.id);
    assert.equal(nextPage.items[0].id, additional.id);
    assert.match(await (await call(endpoint + "/export?method=upi", 200, { cookie })).text(), /UTR-Credit-982/);
    assert.equal(Buffer.from(await (await call(detail + "/receipt", 200, { cookie })).arrayBuffer()).subarray(0, 5).toString(), "%PDF-");

    const evidence = new FormData();
    const pdf = new Blob(["%PDF-1.7\nSynthetic evidence"], { type: "application/pdf" });
    evidence.set("file", pdf, "synthetic.pdf");
    const upload = () => fetch(new URL(detail + "/evidence", origin), { method: "POST",
      headers: { Cookie: cookie, Origin: origin }, body: evidence });
    const file = await upload();
    assert.equal(file.status, 201);
    const { id: evidenceId } = await file.json();
    assert.equal((await (await upload()).json()).id, evidenceId);
    assert.equal(await (await call(detail + "/evidence/" + evidenceId, 200, { cookie })).text(), await pdf.text());
    await call(otherPrefix + "/payments/" + original.id + "/evidence/" + evidenceId, 404, { cookie });

    await submit(detail + "/reverse", { reason: " " }, 400);
    await pool.query('update payflow.member set role=\'member\' where "organizationId"=$1', [org]);
    await call(detail, 200, { cookie });
    await submit(detail + "/reverse", { reason: "Invalid bank credit" }, 403);
    await submit(detail + "/allocate", competing, 403);
    await submit(endpoint + "/record", { ...record, method: "other" }, 403);
    await pool.query('update payflow.member set role=\'owner\' where "organizationId"=$1', [org]);
    await submit(prefix + "/invoices/" + second + "/close", { status: "written_off", reason: "Prior invoice adjustment" }, 200);
    const reverse = { reason: "Bank returned the payment" };
    const reversalKey = randomUUID();
    const results = await Promise.all([
      submit(detail + "/reverse", reverse, 202, reversalKey).then((res) => res.json()),
      submit(detail + "/reverse", reverse, 202, reversalKey).then((res) => res.json()),
    ]);
    assert.equal(results[0].approvalRequestId, results[1].approvalRequestId);
    const reviewer = await getReviewer();
    assert.equal((await authorizeFixture(pool, prefix, results[0].approvalRequestId, reviewer)).status, "executed");
    const reversed = await (await call(detail, 200, { cookie })).json();
    assert.equal(reversed.status, "reversed");
    assert.equal(reversed.reversal.reason, reverse.reason);
    assert.equal(reversed.allocations.length, 4);
    assert.equal(reversed.appliedPaise, "0");
    await submit(detail + "/reverse", { reason: "Different reason" }, 409, reversalKey);
    await submit(detail + "/reverse", reverse, 409);
    await submit(detail + "/allocate", competing, 409);
    assert.equal((await invoice(bill)).balancePaise, "30003");
    assert.equal((await invoice(bill)).paidPaise, "0");
    const reopened = await invoice(second);
    assert.equal(reopened.status, "issued");
    assert.equal(reopened.writeOffPaise, "20003");
    assert.equal(reopened.balancePaise, "10000");
    assert.equal((await dashboard()).totalPaise, "99");
    const overview = await (await call(prefix + "/analytics/overview", 200, { cookie })).json();
    assert.equal(overview.metrics.collected, "99");
    assert.equal(overview.metrics.outstanding.amountPaise, "40003");
    await submit(reminder + "/send", { approvalId }, 409);
    await submit(reminder + "/approve", { revision: 1 }, 409);
    const audit = await pool.query("select action from payflow.audit_events where organization_id=$1 and resource_id=$2", [org, original.id]);
    assert.deepEqual(audit.rows.map((row) => row.action).sort(),
      ["payment.allocated", "payment.allocated", "payment.evidence_added", "payment.recorded", "payment.reversed"]);

    const yesterday = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
    const correcting = await (await submit(endpoint + "/record", { customerId: firstCustomer.id, receivedOn: yesterday,
      amountPaise: "100", method: "cash" }, 201)).json();
    const correction = await (await submit(endpoint + "/" + correcting.id + "/reverse", reverse, 202)).json();
    assert.equal((await authorizeFixture(pool, prefix, correction.approvalRequestId, reviewer)).status, "executed");
    const collections = async (day) => (await (await call(prefix + "/analytics/overview?from=" + day + "&to=" + day,
      200, { cookie })).json()).metrics.collected;
    assert.equal(await collections(yesterday), "100");
    assert.equal(await collections(date), "-1");
  });
});

test("Payments workspace records, allocates, and reverses credit in Chromium", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_PAYMENTS_BROWSER !== "1",
}, async () => {
  await fixture(async ({ pool, cookie, prefix, firstCustomer, getReviewer }) => {
    const frontend = process.env.TEST_FRONTEND_URL;
    const invoiceId = await createInvoice(prefix, cookie, firstCustomer.id, "BROWSER-PAY-1");
    await call("/api/auth/organization/set-active", 200, { method: "POST", cookie,
      body: { organizationId: prefix.split("/").at(-1) } });
    const browser = await launchChromium();
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const separator = cookie.indexOf("=");
      await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: frontend, httpOnly: true }]);
      const page = await context.newPage();
      await page.clock.install();
      await page.goto(frontend + "/workspace/payments");
      await page.getByText("Record payment", { exact: true }).click();
      await page.getByRole("combobox", { name: "Customer", exact: true }).selectOption(firstCustomer.id);
      await page.getByLabel("Amount (₹)", { exact: true }).fill("300.03");
      await page.getByRole("combobox", { name: "Payment method", exact: true }).first().selectOption("cash");
      await page.getByRole("button", { name: "Confirm payment" }).click();
      await page.waitForURL("**/workspace/payments/*");
      await page.getByRole("heading", { name: "Payment details" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Download receipt" }).count(), 1);
      await page.getByText("Allocate available credit", { exact: true }).click();
      await page.getByRole("button", { name: "Settle invoice" }).click();
      await page.getByRole("button", { name: "Confirm allocation" }).click();
      await page.getByText("Allocated", { exact: true }).waitFor();
      assert.equal((await (await call(prefix + "/invoices/" + invoiceId, 200, { cookie })).json()).balancePaise, "0");
      await page.getByText("Reverse payment", { exact: true }).click();
      await page.getByLabel("Reversal reason").fill("Synthetic returned payment");
      await page.getByRole("button", { name: "Request reversal" }).click();
      await page.waitForURL("**/workspace/approvals/*");
      await page.getByText("A different authorized person must approve this request.").waitFor();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("link", { name: /1 pending approval/ }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      const reviewer = await getReviewer();
      await call("/api/auth/organization/set-active", 200, { method: "POST", cookie: reviewer.cookie,
        body: { organizationId: prefix.split("/").at(-1) } });
      const secondContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const split = reviewer.cookie.indexOf("=");
      await secondContext.addCookies([{ name: reviewer.cookie.slice(0, split), value: reviewer.cookie.slice(split + 1), url: frontend, httpOnly: true }]);
      const review = await secondContext.newPage();
      await review.goto(page.url());
      await review.getByLabel("Decision").selectOption("approve");
      await review.getByRole("button", { name: "Approve and queue" }).click();
      await review.getByText("Approved and queued for execution.", { exact: true }).first().waitFor();
      assert.equal((await (await call(prefix + "/invoices/" + invoiceId, 200, { cookie })).json()).balancePaise, "0");
      await page.bringToFront();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.clock.fastForward(31_000);
      await page.getByRole("link", { name: /1 pending approval/ }).waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 390, height: 844 });
      await new ApprovalService({ pool }).runDue();
      await review.getByRole("button", { name: "Refresh execution status" }).click();
      await review.getByText("Payment reversed and balances restored", { exact: true }).first().waitFor();
      assert.equal((await (await call(prefix + "/invoices/" + invoiceId, 200, { cookie })).json()).balancePaise, "30003");
      await page.getByRole("link", { name: "View payment and uploaded evidence" }).click();
      await page.getByRole("link", { name: "Back to payments" }).click();
      await page.getByRole("table", { name: "Payment directory" }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 1440, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      await browser.close();
    }
  });
});

test("payments are atomic and protect balances from replays and concurrent overpayments", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix, firstCustomer, otherCustomer }) => {
    const first = await createInvoice(prefix, cookie, firstCustomer.id, "PAY-1");
    const second = await createInvoice(prefix, cookie, firstCustomer.id, "PAY-2");
    const draft = await createInvoice(prefix, cookie, firstCustomer.id, "PAY-3", false);
    const foreign = await createInvoice(otherPrefix, cookie, otherCustomer.id, "PAY-4");
    const endpoint = `${prefix}/payments`;
    const balance = async (invoiceId) =>
      (await (await call(`${prefix}/invoices/${invoiceId}`, 200, { cookie })).json()).balancePaise;
    const record = (allocations, status, key = randomUUID()) => call(`${endpoint}/record`, status, {
      method: "POST", cookie, headers: { "Idempotency-Key": key },
      body: { receivedOn: "2026-12-01", allocations,
        amountPaise: String(allocations.reduce((sum, item) => sum + BigInt(item.amountPaise), 0n)) },
    });
    const allocation = (invoiceId, amountPaise) => ({ invoiceId, amountPaise });
    await record([allocation(draft, "10")], 409);
    await record([allocation(first, "10"), allocation(foreign, "1")], 404);
    assert.equal(await balance(first), "30003");
    const [lower, higher] = [first, second].sort();
    await record([allocation(lower, "10"), allocation(higher, "30004")], 409);
    assert.equal(await balance(lower), "30003");
    assert.equal(await balance(higher), "30003");

    const key = randomUUID();
    const parts = [allocation(first, "10000"), allocation(second, "5000")];
    const duplicates = await Promise.all([record(parts, 201, key), record([...parts].reverse(), 201, key)]);
    const [paid, replay] = await Promise.all(duplicates.map((response) => response.json()));
    assert.deepEqual(replay, paid);
    assert.equal(paid.amountPaise, "15000");
    assert.equal(await balance(first), "20003");
    assert.equal(await balance(second), "25003");
    await record([allocation(first, "1")], 409, key);
    await call(`${otherPrefix}/payments/${paid.id}`, 404, { cookie });

    const competing = await Promise.all([
      record([allocation(first, "15000")], undefined),
      record([allocation(first, "15000")], undefined),
    ]);
    assert.deepEqual(competing.map(({ status }) => status).sort(), [201, 409]);
    assert.equal(await balance(first), "5003");
    await record([allocation(first, "5004")], 409);
    await record([allocation(first, "5003")], 201);
    assert.equal(await balance(first), "0");
    await call(`${prefix}/disputes`, 409, { method: "POST", cookie,
      body: { invoiceId: first, reason: "Already settled" } });
    const { items } = await (await call(endpoint, 200, { cookie })).json();
    assert.equal(items.length, 3);
    const filtered = await (await call(`${endpoint}?invoiceId=${second}`, 200, { cookie })).json();
    assert.deepEqual(filtered.items.map(({ id }) => id), [paid.id]);
    const event = await pool.query("SELECT count(*)::int AS count FROM payflow.audit_events WHERE resource_id = $1", [paid.id]);
    assert.equal(event.rows[0].count, 1);
  });
});

test("workspace renders invoice, allocation, and dispute data through the normal frontend entry points",
  { skip: !process.env.TEST_FRONTEND_URL }, async () => {
    await fixture(async ({ cookie, prefix, firstCustomer }) => {
      const base = process.env.TEST_FRONTEND_URL;
      const orgId = prefix.split("/").at(-1);
      await call("/api/auth/organization/set-active", 200, { method: "POST", cookie, base, body: { organizationId: orgId } });
      const screen = await call("/workspace/invoices?new=1", 200, { cookie, base });
      assert.match(await screen.text(), /Save draft/);
      const draft = await (await call(`${prefix}/invoices`, 201, {
        method: "POST", cookie, base, body: { customerId: firstCustomer.id, number: "WORKSPACE-1",
          dueDate: "2026-12-31", items: [line] },
      })).json();
      const detail = `/workspace/invoices?invoice=${draft.id}`;
      assert.match(await (await call(detail, 200, { cookie, base })).text(), /Issue invoice/);
      await call(`${prefix}/invoices/${draft.id}/issue`, 200, { method: "POST", cookie, base });
      await call(`${prefix}/payments/record`, 201, { method: "POST", cookie, base,
        headers: { "Idempotency-Key": randomUUID() }, body: { receivedOn: "2026-12-01", amountPaise: "10000",
          allocations: [{ invoiceId: draft.id, amountPaise: "10000" }] },
      });
      const dispute = await (await call(`${prefix}/disputes`, 201, {
        method: "POST", cookie, base, body: { invoiceId: draft.id, reason: "Verify receipt in workspace" },
      })).json();
      const issuedPage = await call(`${detail}&dispute=${dispute.id}`, 200, { cookie, base });
      const html = await issuedPage.text();
      assert.match(html, /₹100\.00/);
      assert.match(html, /₹200\.03/);
      assert.match(html, /Verify receipt in workspace/);
      assert.match(html, /Update dispute/);
      const analytics = await (await call(`${prefix}/analytics/receivables`, 200, { cookie, base })).json();
      assert.equal(analytics.totals.outstanding.amountPaise, "20003");
      assert.equal(analytics.totals.disputed.amountPaise, "20003");
      assert.equal(analytics.forecast.windows[2].amountPaise, "0");
      assert.ok(analytics.attention[0].reasons.includes("Active dispute (+40)"));
      const overview = await (await call("/workspace", 200, { cookie, base })).text();
      assert.match(overview, /Receivables Aging/);
      assert.match(overview, /Expected Inflows/);
      assert.match(overview, /WORKSPACE-1/);
    });
  });

test("drafts can be replaced and issuance freezes a tenant-scoped invoice", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix, firstCustomer, otherCustomer }) => {
    const endpoint = `${prefix}/invoices`;
    const body = { customerId: firstCustomer.id, number: "INV-1", dueDate: "2026-12-31", items: [line] };
    await call(endpoint, 404, { method: "POST", cookie, body: { ...body, customerId: otherCustomer.id } });
    const draft = await (await call(endpoint, 201, { method: "POST", cookie, body })).json();
    assert.equal(draft.status, "draft");
    assert.equal(draft.totalPaise, "30003");
    assert.equal(draft.balancePaise, "30003");
    await call(endpoint, 409, { method: "POST", cookie, body });
    await call(`${otherPrefix}/invoices`, 201, { method: "POST", cookie, body: { ...body, customerId: otherCustomer.id } });
    await call(`${otherPrefix}/invoices/${draft.id}`, 404, { cookie });

    const detail = `${endpoint}/${draft.id}`;
    const updated = await (await call(detail, 200, {
      method: "PATCH", cookie, body: { ...body, items: [{ ...line, quantity: 2 }, { ...line, quantity: 1, unitPricePaise: "1" }] },
    })).json();
    assert.equal(updated.totalPaise, "20003");
    assert.deepEqual(updated.items.map((item) => item.totalPaise), ["20002", "1"]);
    const issued = await (await call(`${detail}/issue`, 200, { method: "POST", cookie })).json();
    assert.equal(issued.status, "issued");
    assert.ok(issued.issuedAt);
    assert.deepEqual(await (await call(`${detail}/issue`, 200, { method: "POST", cookie })).json(), issued);
    await call(detail, 409, { method: "PATCH", cookie, body });
    const { items } = await (await call(endpoint, 200, { cookie })).json();
    assert.deepEqual(items.map((item) => item.id), [draft.id]);
    const analytics = await (await call(`${prefix}/analytics/receivables`, 200, { cookie })).json();
    assert.equal(analytics.totals.outstanding.amountPaise, "20003");
    await call(`${prefix}/analytics/receivables`, 401);
    const otherAnalytics = await (await call(`${otherPrefix}/analytics/receivables`, 200, { cookie })).json();
    assert.equal(otherAnalytics.totals.outstanding.amountPaise, "0");
    const audit = await pool.query("SELECT action FROM payflow.audit_events WHERE resource_id = $1 ORDER BY created_at", [draft.id]);
    assert.deepEqual(audit.rows.map(({ action }) => action), ["invoice.created", "invoice.updated", "invoice.issued"]);
  });
});

test("dispute transition rules keep final states closed", () => {
  assert.equal(canTransition("open", "in_review"), true);
  assert.equal(canTransition("open", "resolved"), false);
  assert.equal(canTransition("in_review", "resolved"), true);
  assert.equal(canTransition("resolved", "open"), false);
  assert.equal(canTransition("rejected", "in_review"), false);
});

test("disputes enforce one active case and persist ordered, tenant-scoped history", async () => {
  await fixture(async ({ pool, cookie, prefix, otherPrefix, firstCustomer }) => {
    const invoiceId = await createInvoice(prefix, cookie, firstCustomer.id, "DSP-1");
    const draftId = await createInvoice(prefix, cookie, firstCustomer.id, "DSP-2", false);
    const endpoint = `${prefix}/disputes`;
    const open = (id, status) => call(endpoint, status, { method: "POST", cookie,
      body: { invoiceId: id, reason: "Customer requested proof of delivery." } });
    await open(draftId, 409);
    await call(`${otherPrefix}/disputes`, 404, {
      method: "POST", cookie, body: { invoiceId, reason: "Cross-tenant attempt" },
    });
    const attempts = await Promise.all([open(invoiceId, undefined), open(invoiceId, undefined)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const dispute = await attempts.find(({ status }) => status === 201).json();
    assert.equal(dispute.history.length, 1);
    const register = async (org = prefix) => (await (await call(`${org}/invoices`, 200, { cookie })).json()).items;
    const listed = (await register()).find(({ id }) => id === invoiceId);
    assert.equal(listed.customerName, firstCustomer.name);
    assert.equal(listed.hasActiveDispute, true);
    assert.equal((await register(otherPrefix)).some(({ id }) => id === invoiceId), false);
    const path = `${endpoint}/${dispute.id}`;
    const transition = (status, http) => call(`${path}/transition`, http, {
      method: "POST", cookie, body: { status, note: "Synthetic review entry." },
    });
    await call(`${otherPrefix}/disputes/${dispute.id}`, 404, { cookie });
    await call(`${otherPrefix}/disputes/${dispute.id}/transition`, 404, {
      method: "POST", cookie, body: { status: "in_review", note: "Cross-tenant attempt" },
    });
    await transition("resolved", 409);
    await transition("in_review", 200);
    const changes = await Promise.all([transition("resolved", undefined), transition("rejected", undefined)]);
    assert.deepEqual(changes.map(({ status }) => status).sort(), [200, 409]);
    const resolved = await (await call(path, 200, { cookie })).json();
    assert.deepEqual(resolved.history.map(({ sequence, fromStatus, toStatus }) =>
      [sequence, fromStatus, toStatus]), [[1, null, "open"], [2, "open", "in_review"], [3, "in_review", resolved.status]]);
    assert.ok(resolved.history.every(({ actorId }) => actorId === resolved.history[0].actorId));
    assert.equal(resolved.history[2].note, "Synthetic review entry.");
    assert.equal((await register()).find(({ id }) => id === invoiceId).hasActiveDispute, false);
    await transition("in_review", 409);
    await open(invoiceId, 201);
    const { items } = await (await call(`${endpoint}?invoiceId=${invoiceId}`, 200, { cookie })).json();
    assert.equal(items.length, 2);
    const invoice = await (await call(`${prefix}/invoices/${invoiceId}`, 200, { cookie })).json();
    assert.equal(invoice.balancePaise, "30003");
    const audit = await pool.query("SELECT metadata FROM payflow.audit_events WHERE resource_id = $1", [dispute.id]);
    assert.equal(audit.rowCount, 3);
    assert.ok(audit.rows.every(({ metadata }) => !("note" in metadata)));
  });
});
