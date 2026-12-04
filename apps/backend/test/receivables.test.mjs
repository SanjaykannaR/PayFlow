import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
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
    await run({ pool, cookie, prefix, otherPrefix, firstCustomer, otherCustomer });
  } finally {
    try {
      for (const table of ["audit_events", "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals", "reminder_draft_history", "reminder_drafts", "collection_runs", "dispute_history", "disputes", "payment_allocations", "payments",
        "invoice_items", "invoices", "customers"]) {
        await pool.query(`DELETE FROM payflow.${table} WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug = ANY($1))`, [slugs]);
      }
      await pool.query("DELETE FROM payflow.organizations WHERE slug = ANY($1)", [slugs]);
      await pool.query('DELETE FROM payflow."user" WHERE email = $1', [email]);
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
      disputed: { amountPaise: "21003", count: 1 }, dueSoon: { amountPaise: "30003", count: 1 },
      collected: "35003", highRisk: 1, efficiencyBps: 10000, paymentDaysHundredths: 1300,
    });
    assert.equal(report.previousMetrics.collected, "4000");
    assert.equal(report.previousMetrics.disputed.amountPaise, "0");
    assert.deepEqual(report.forecast.windows.map((window) => window.amountPaise), Array(4).fill("30003"));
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
      assert.ok((await overview.text()).includes("AI Financial Insights"));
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
    const orgId = prefix.split("/").at(-1);
    const { rows } = await pool.query(`SELECT id, recipient, subject, body, revision FROM payflow.reminder_drafts
      WHERE organization_id = $1 AND run_id = $2`, [orgId, runId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, status.draftId);
    assert.equal(rows[0].recipient, recipient);
    assert.equal(rows[0].revision, 1);
    assert.ok(rows[0].subject.trim());
    assert.ok(rows[0].body.trim());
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
      const review = page.getByRole("form", { name: "Review reminder draft" });
      await review.getByText(recipient, { exact: false }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        "The mobile invoice page must fit its viewport");
      assert.equal(await review.getByRole("button", { name: "Queue approved email" }).count(), 0);
      const [approved] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === `${prefix}/reminder-drafts/${status.draftId}/approve`),
        review.getByRole("button", { name: "Approve revision" }).click(),
      ]);
      assert.equal(approved.status(), 200);
      assert.equal((await approved.json()).revision, 1);
      assert.equal((await inbox()).length, 0, "Approval should not send mail");
      const [queued] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === `${prefix}/reminder-drafts/${status.draftId}/send`),
        review.getByRole("button", { name: "Queue approved email" }).click(),
      ]);
      assert.equal(queued.status(), 202);
      const { deliveryId } = await queued.json();
      const deliveryPath = `${prefix}/reminder-deliveries/${deliveryId}`;
      let delivery;
      for (let attempt = 0; attempt < 40; attempt++) {
        delivery = await (await call(deliveryPath, 200, { cookie })).json();
        if (!["queued", "sending"].includes(delivery.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.equal(delivery.status, "sent");
      const messages = await inbox();
      assert.equal(messages.length, 1);
      assert.equal(messages[0].Subject, rows[0].subject);
      const message = await fetch(new URL(`/api/v1/message/${messages[0].ID}`, mailpitOrigin));
      assert.equal(message.status, 200);
      const normalizeMailBody = (value) => value.replace(/\r\n/g, "\n").trim();
      assert.equal(normalizeMailBody((await message.json()).Text), normalizeMailBody(rows[0].body));
      await page.reload();
      await review.getByText("Delivery sent", { exact: true }).waitFor();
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
    assert.equal(await pending(), 1);
    const third = await approve(3);
    const { rows } = await pool.query(`SELECT recipient,subject,body,revision,actor_id,invalidated_at
      FROM payflow.reminder_approvals WHERE organization_id=$1 AND draft_id=$2 ORDER BY revision`, [orgId, draftId]);
    assert.equal(rows.length, 3);
    assert.ok(rows[0].invalidated_at && rows[1].invalidated_at);
    assert.deepEqual(rows[2], { recipient: refreshed.recipient, subject: refreshed.subject, body: refreshed.body,
      revision: 3, actor_id: rows[0].actor_id, invalidated_at: null });
    assert.ok(third.approvalId && rows[2].actor_id);
    const audit = await pool.query(`SELECT metadata FROM payflow.audit_events
      WHERE organization_id=$1 AND resource_id=$2 AND action='collections.draft_approved'`, [orgId, draftId]);
    assert.equal(audit.rowCount, 3);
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
      const { deliveryId } = await (await call(`${path}/send`, 202, submission)).json();
      assert.deepEqual(await (await call(`${path}/send`, 202, submission)).json(), { deliveryId });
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
      const history = await (await call(`${prefix}/collection-runs/${runId}/history?limit=100`, 200, { cookie })).json();
      assert.ok(history.items.some((event) => event.action === "collections.delivery_sent"));
      assert.ok(history.items.some((event) => event.action === "collections.approval_invalidated"));
      assert.doesNotMatch(JSON.stringify(history), /@example\.test/);
    }
    await pool.query("UPDATE payflow.invoices SET balance_paise=0 WHERE organization_id=$1 AND id=$2", [orgId, invoiceId]);
    assert.equal(await overdue(), 0);
    await approve(3, 409);
    await pool.query(`UPDATE payflow.member SET role='member' WHERE "organizationId"=$1`, [orgId]);
    await call(path, 403, { cookie });
    await approve(3, 403);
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
