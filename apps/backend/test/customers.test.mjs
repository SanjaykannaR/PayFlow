import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { parseCustomerInput } from "../dist/modules/customers/customer-input.js";
import { csvLine, parseCustomerCsv } from "../dist/modules/customers/customer-csv.js";
import { summarizeCustomerFinances } from "../dist/modules/customers/customer-profile.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;

function request(path, { method = "GET", cookie, body, requestOrigin = origin } = {}) {
  return fetch(new URL(path, origin), {
    method,
    headers: {
      Origin: requestOrigin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("customer input normalizes fields and rejects invalid or unexpected values", () => {
  assert.deepEqual(parseCustomerInput({ name: "  Aster Tools ", email: " accounts@example.test " }, "create"),
    { name: "Aster Tools", email: "accounts@example.test" });
  assert.deepEqual(parseCustomerInput({ email: null }, "update"), { email: null });
  for (const body of [{}, [], { name: " " }, { name: "a".repeat(161) }, { name: "a\0" },
    { email: "invalid" }, { organizationId: randomUUID() }]) {
    assert.throws(() => parseCustomerInput(body, "update"), { status: 400 });
  }
  assert.throws(() => parseCustomerInput({ email: null }, "create"), { status: 400 });
});

test("Customer 360 validates GSTIN, exact credit limits, and quoted spreadsheet inputs", () => {
  const input = parseCustomerInput({ name: "Demo Co", gstin: " 29abcde1234f1z0 ",
    creditLimitPaise: "999999999999999", paymentTermsDays: 0, collectionPreference: "paused" }, "create");
  assert.equal(input.gstin, "29ABCDE1234F1Z0");
  assert.equal(input.creditLimitPaise, 999_999_999_999_999n);
  for (const fields of [{ gstin: "00ABCDE1234F1Z0" }, { paymentTermsDays: 365.5 }, { creditLimitPaise: "10.25" },
    { collectionPreference: "auto-send" }, { phone: "call-me" }]) {
    assert.throws(() => parseCustomerInput({ name: "Demo Co", ...fields }, "create"), { status: 400 });
  }
  const record = parseCustomerCsv('\uFEFFname,phone,billingAddress,paymentTermsDays,risk\r\n' +
    csvLine(["Demo, Co", "+91 55555 01010", 'Unit "A"\nIndustrial Park', 30, "high"]));
  assert.deepEqual(record[0].data, { name: "Demo, Co", phone: "+91 55555 01010", billingAddress: 'Unit "A"\nIndustrial Park', paymentTermsDays: 30 });
  assert.throws(() => parseCustomerCsv('name,gstin\nDemo Co,bad'), /CSV record 2/);
  assert.throws(() => parseCustomerCsv('name\n"missing quote'), { status: 400 });
  assert.equal(csvLine(["=SUM(1,2)"]), "\"'=SUM(1,2)\"");
  const report = summarizeCustomerFinances({ invoiced:"1000",paid:"550",outstanding:"450",overdue:"200",
    settled:3,onTime:2,daysLate:"2",brokenPromises:1,lastPaymentDate:"2026-06-01" }, 800n);
  assert.equal(report.averageDelayHundredths, 67);
  assert.equal(report.onTimeBps, 6667);
  assert.equal(report.utilizationBps, "5625");
});

test("customer API scopes reads and writes to current tenant membership", async () => {
  assert.ok(process.env.DATABASE_URL, "Use a disposable test database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const slugs = [`aster-${suffix}`, `lotus-${suffix}`];
  const emails = [`owner-${suffix}@example.test`, `staff-${suffix}@example.test`];

  async function signUp(email) {
    const response = await request("/api/auth/sign-up/email", {
      method: "POST", body: { name: "Test Finance User", email, password: `Test-${suffix}` },
    });
    assert.equal(response.status, 200, await response.clone().text());
    const { user } = await response.json();
    const cookie = response.headers.getSetCookie().map((value) => value.split(";")[0])
      .find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    return { id: user.id, cookie };
  }

  async function createOrganization(slug, cookie) {
    const response = await request("/api/auth/organization/create", {
      method: "POST", cookie, body: { name: slug, slug },
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).id;
  }

  try {
    const openApi = await request("/api/v1/docs-json");
    assert.equal(openApi.status, 200);
    const contract = await openApi.json();
    const paths = contract.paths["/api/v1/orgs/{orgId}/customers"];
    assert.deepEqual(paths.post.security, [{ cookie: [] }]);
    assert.equal(contract.components.securitySchemes.cookie.name, "payflow.session_token");

    const owner = await signUp(emails[0]);
    const staff = await signUp(emails[1]);
    const first = await createOrganization(slugs[0], owner.cookie);
    const second = await createOrganization(slugs[1], owner.cookie);
    await pool.query('INSERT INTO payflow.member (id, "organizationId", "userId", role) VALUES ($1, $2, $3, $4)',
      [randomUUID(), first, staff.id, "member"]);

    const endpoint = `/api/v1/orgs/${first}/customers`;
    const otherEndpoint = `/api/v1/orgs/${second}/customers`;
    const create = { method: "POST", cookie: owner.cookie, body: { name: " Aster Tools ", email: "billing@example.test" } };
    assert.equal((await request(endpoint)).status, 401);
    assert.equal((await request(endpoint, { ...create, requestOrigin: "https://example.test" })).status, 403);
    assert.equal((await request(endpoint, { ...create, cookie: staff.cookie })).status, 403);
    assert.equal((await request(endpoint, { ...create, body: { name: " ", email: false } })).status, 400);
    const created = await request(endpoint, create);
    assert.equal(created.status, 201, await created.clone().text());
    const customer = await created.json();
    assert.equal(customer.organizationId, first);
    assert.equal(customer.name, "Aster Tools");
    assert.equal(customer.email, "billing@example.test");
    if (process.env.TEST_FRONTEND_URL) {
      const screen = new URL("/workspace/customers", process.env.TEST_FRONTEND_URL);
      const render = await fetch(screen, { headers: { Cookie: owner.cookie } });
      assert.equal(render.status, 200);
      assert.match(await render.text(), /Add customer/);
      const proxy = await fetch(new URL(`${otherEndpoint}?limit=1`, screen), {
        headers: { Cookie: owner.cookie },
      });
      assert.equal(proxy.status, 200);
      assert.deepEqual((await proxy.json()).items, []);
    }
    assert.equal((await request(endpoint, { ...create, body: { name: "Lotus Packaging" } })).status, 201);
    assert.equal((await request(otherEndpoint, { ...create, body: { name: "Another Tenant Customer" } })).status, 201);

    const page = await request(`${endpoint}?limit=1`, { cookie: staff.cookie });
    assert.equal(page.status, 200);
    const { items, nextCursor } = await page.json();
    assert.equal(items.length, 1);
    assert.equal(nextCursor, items[0].id);
    const next = await request(`${endpoint}?limit=1&after=${nextCursor}`, { cookie: staff.cookie });
    assert.equal(next.status, 200);
    const remaining = await next.json();
    assert.equal(remaining.items.length, 1);
    assert.notEqual(remaining.items[0].id, nextCursor);
    assert.equal(remaining.items[0].organizationId, first);
    assert.equal(remaining.nextCursor, null);
    assert.equal((await request(`${endpoint}?limit=101`, { cookie: owner.cookie })).status, 400);

    const detail = `${endpoint}/${customer.id}`;
    const otherDetail = `${otherEndpoint}/${customer.id}`;
    const update = { method: "PATCH", cookie: owner.cookie, body: { name: "Aster Tools India", email: null } };
    assert.equal((await request(detail, { cookie: staff.cookie })).status, 200);
    assert.equal((await request(otherEndpoint, { cookie: staff.cookie })).status, 403);
    assert.equal((await request(otherDetail, { cookie: owner.cookie })).status, 404);
    assert.equal((await request(otherDetail, update)).status, 404);
    assert.equal((await request(detail, { ...update, cookie: staff.cookie })).status, 403);
    await pool.query('UPDATE payflow.member SET role = $1 WHERE "organizationId" = $2 AND "userId" = $3',
      ["admin", first, staff.id]);
    const updated = await request(detail, { ...update, cookie: staff.cookie });
    assert.equal(updated.status, 200, await updated.clone().text());
    const saved = await updated.json();
    assert.equal(saved.name, "Aster Tools India");
    assert.equal(saved.email, null);
    async function call(path, status, options = {}) {
      const response = await request(path, { cookie: owner.cookie, ...options });
      assert.equal(response.status, status, await response.clone().text());
      return response;
    }
    await call(detail, 200, { method: "PATCH", body: { gstin: "29ABCDE1234F1Z0", email: "team@example.test",
      companyName: "Aster Tools India Pvt Ltd", paymentTermsDays: 30, creditLimitPaise: "50000" } });
    await call(endpoint, 409, { method: "POST", body: { name: " aster   tools india ", email: "TEAM@example.test" } });
    const concurrent = { method: "POST", cookie: owner.cookie, body: { name: "Concurrent Demo", gstin: "27ABCDE1234F1Z0" } };
    const duplicates = await Promise.all([request(endpoint, concurrent), request(endpoint, concurrent)]);
    assert.deepEqual(duplicates.map(({ status }) => status).sort(), [201, 409]);
    await call(otherEndpoint, 201, { method: "POST", body: { name: "Different Tenant", gstin: "29ABCDE1234F1Z0" } });
    await call(`${endpoint}/import`, 409, { method: "POST", body: { csv: "name,gstin\r\nRolled Back,\r\nDuplicate,29ABCDE1234F1Z0" } });
    const rollBack = await (await call(`${endpoint}/directory?q=Rolled%20Back`, 200)).json();
    assert.equal(rollBack.total, 0);
    await call(`${endpoint}/import`, 201, { method: "POST", body: { csv: 'name,companyName\r\n"Demo, Packaging",Packaging Ltd' } });
    const q = await (await call(`${endpoint}/directory?q=Aster&sort=outstanding&direction=desc`, 200)).json();
    assert.equal(q.total, 1);
    assert.equal(q.items[0].gstin, "29ABCDE1234F1Z0");
    const overshotPage = await (await call(`${endpoint}/directory?q=Aster&page=2`, 200)).json();
    assert.equal(overshotPage.total, 1);
    assert.deepEqual(overshotPage.items, []);
    const exportCsv = await call(`${endpoint}/directory.csv?q=Aster`, 200);
    assert.match(exportCsv.headers.get("content-disposition"), /attachment/);
    assert.match(await exportCsv.text(), /Aster Tools India Pvt Ltd/);

    const contact = await (await call(`${detail}/contacts`, 201, { method: "POST",
      body: { name: "Synthetic Finance Contact", email: "payable@example.test", role: "Accounts Payable" } })).json();
    await call(`${otherDetail}/contacts/${contact.id}`, 404, { method: "PATCH", body: { name: "Tenant mismatch" } });
    await call(`${detail}/contacts/${contact.id}`, 200, { method: "PATCH", body: { name: "Finance Desk" } });
    await call(`${detail}/notes`, 201, { method: "POST", body: { body: "Synthetic private note text" } });

    const date = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const invoicePath = `/api/v1/orgs/${first}/invoices`;
    const invoiceBody = (number, offset) => ({ number, customerId: customer.id, dueDate: date(offset),
      items: [{ description: "Synthetic machined parts", quantity: 1, unitPricePaise: "10001" }] });
    const invoiceIds = [];
    for (const [number, offset] of [["ASTER-1", -3], ["ASTER-2", -2]]) {
      const invoice = await (await call(invoicePath, 201, { method: "POST", body: invoiceBody(number, offset) })).json();
      invoiceIds.push(invoice.id);
      await call(`${invoicePath}/${invoice.id}/issue`, 200, { method: "POST" });
    }
    const payment = await fetch(new URL(`/api/v1/orgs/${first}/payments/record`, origin), { method: "POST",
      headers: { Cookie: owner.cookie, Origin: origin, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
      body: JSON.stringify({ receivedOn: date(-1), amountPaise: "13001", allocations:
        [{ invoiceId: invoiceIds[0], amountPaise: "10001" }, { invoiceId: invoiceIds[1], amountPaise: "3000" }] }),
    });
    assert.equal(payment.status, 201, await payment.clone().text());
    await call(`/api/v1/orgs/${first}/disputes`, 201, { method: "POST",
      body: { invoiceId: invoiceIds[1], reason: "Synthetic delivery mismatch" } });
    const promise = await (await call(`${detail}/promises`, 201, { method: "POST",
      body: { dueDate: date(-1), amountPaise: "5000" } })).json();
    const payments = await (await call(`${detail}/profile?tab=payments`, 200)).json();
    const invoice = `${invoicePath}/${invoiceIds[0]}`;
    const pdf = await call(`${invoice}/pdf`, 200);
    const bytes = await pdf.arrayBuffer();
    const form = new FormData();
    form.set("file", new Blob([bytes], { type: "application/pdf" }), "synthetic-customer-invoice.pdf");
    const upload = await fetch(new URL(`${invoice}/documents`, origin), {
      method: "POST", headers: { Cookie: owner.cookie, Origin: origin }, body: form,
    });
    assert.equal(upload.status, 201, await upload.clone().text());
    const document = await upload.json();
    const documents = await (await call(`${detail}/profile?tab=documents`, 200, { cookie: staff.cookie })).json();
    assert.equal(documents.total, 1);
    assert.deepEqual(documents.items.map(({ id, invoiceId, name }) => [id, invoiceId, name]),
      [[document.id, invoiceIds[0], "synthetic-customer-invoice.pdf"]]);
    const download = await call(`${invoice}/documents/${document.id}`, 200, { cookie: staff.cookie });
    assert.deepEqual(await download.arrayBuffer(), bytes);
    await call(`${otherDetail}/profile?tab=documents`, 404);
    assert.deepEqual(payments.items.map(({ amountPaise, invoiceCount }) => [amountPaise, invoiceCount]), [["13001", 2]]);
    const profile = await (await call(`${detail}/profile`, 200)).json();
    assert.equal(profile.contacts[0].name, "Finance Desk");
    assert.equal(profile.notes[0].body, "Synthetic private note text");
    assert.deepEqual(profile.summary, { invoicedPaise: "20002", collectedPaise: "13001", outstandingPaise: "7001", overduePaise: "7001",
      lastPaymentDate: date(-1), settledInvoices: 1, averageDelayHundredths: 200, onTimeBps: 0, utilizationBps: "1400", brokenPromises: 1 });
    const behavior = await (await call(`${detail}/profile?tab=payment-behavior`, 200)).json();
    assert.equal(behavior.trends.length, 12);
    assert.equal(behavior.trends.reduce((sum, row) => sum + Number(row.collectedPaise), 0), 13001);
    const risk = await (await call(`${detail}/profile?tab=risk-analysis`, 200)).json();
    assert.deepEqual(risk.items.map(({ level, score }) => [level, score]), [["High", 65]]);
    assert.equal((await (await call(`${detail}/profile?tab=payment-promises`, 200)).json()).items[0].status, "broken");
    await call(`${detail}/promises/${promise.id}`, 200, { method: "PATCH", body: { status: "kept" } });
    await call(`${detail}/promises/${promise.id}`, 409, { method: "PATCH", body: { status: "cancelled" } });
    const timeline = await (await call(`${detail}/profile?tab=activity-timeline`, 200)).json();
    for (const action of ["customer.note_added", "invoice.issued", "payment.recorded", "dispute.opened"]) {
      assert.ok(timeline.items.some((entry) => entry.action === action));
    }
    await call(`${otherDetail}/profile`, 404);
    await pool.query('UPDATE payflow.member SET role=$1 WHERE "organizationId"=$2 AND "userId"=$3', ["member", first, staff.id]);
    await call(`${detail}/profile?tab=communications`, 403, { cookie: staff.cookie });
    const memberProfile = await (await call(`${detail}/profile`, 200, { cookie: staff.cookie })).json();
    assert.deepEqual(memberProfile.notes, []);
    await call(detail, 404, { method: "DELETE" });
    await call(`${detail}/lifecycle`, 200, { method: "POST", body: { status: "archived" } });
    await call(invoicePath, 409, { method: "POST", body: invoiceBody("ARCHIVED-CANNOT-INVOICE", 3) });
    const archived = await (await call(`${endpoint}/directory?status=archived&risk=high`, 200)).json();
    assert.equal(archived.items[0].outstandingPaise, "7001");
    await call(`${detail}/lifecycle`, 200, { method: "POST", body: { status: "active" } });
    const frontend = process.env.TEST_FRONTEND_URL;
    if (frontend && process.env.PAYFLOW_TEST_CUSTOMER_BROWSER === "1") {
      await call("/api/auth/organization/set-active", 200, { method: "POST", body: { organizationId: first } });
      const { chromium } = await import("playwright");
      const channel = process.env.PAYFLOW_TEST_BROWSER_CHANNEL;
      const browser = await chromium.launch(channel ? { channel } : {});
      try {
        const context = await browser.newContext({ baseURL: frontend, viewport: { width: 1440, height: 900 } });
        const i = owner.cookie.indexOf("=");
        await context.addCookies([{ name: owner.cookie.slice(0, i), value: owner.cookie.slice(i + 1), url: frontend, httpOnly: true }]);
        const page = await context.newPage();
        await page.goto("/workspace/customers");
        await page.getByRole("button", { name: "Import CSV" }).click();
        await page.getByLabel("Customer CSV", { exact: true }).setInputFiles({
          name: "synthetic-customers.csv", mimeType: "text/csv", buffer: Buffer.from("name,email\r\nBrowser Demo Customer,browser@example.test"),
        });
        await page.getByRole("button", { name: "Import customers" }).click();
        await page.getByText("Imported 1 customer.", { exact: true }).waitFor();
        await page.getByRole("searchbox", { name: "Search" }).fill("Aster");
        await page.getByRole("button", { name: "Apply filters" }).click();
        const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
        assert.equal(download.suggestedFilename(), "payflow-customers.csv");
        await page.getByRole("link", { name: "Aster Tools India", exact: true }).click();
        await page.getByRole("heading", { name: "Aster Tools India", exact: true }).waitFor();
        await page.getByText("Synthetic private note text", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Edit customer" }).click();
        await page.getByLabel("Payment terms (days)").fill("45");
        await page.getByRole("button", { name: "Save customer" }).click();
        await page.getByRole("status").getByText("Customer updated.").waitFor();
        await page.getByRole("button", { name: "Close form" }).click();
        await page.getByRole("link", { name: "Payment Behavior", exact: true }).click();
        await page.getByRole("heading", { name: "Historical payment trends" }).waitFor();
        await page.getByRole("link", { name: "Documents", exact: true }).click();
        await page.getByRole("heading", { name: "Documents", exact: true }).waitFor();
        await page.getByRole("link", { name: "Download synthetic-customer-invoice.pdf" }).waitFor();
        for (const width of [820, 390, 320]) {
          await page.setViewportSize({ width, height: 780 });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        await page.goto("/workspace/invoices?new=1");
        await page.getByRole("combobox", { name: "Customer", exact: true }).selectOption(customer.id);
        await page.waitForFunction((expected) => document.querySelector('input[name="dueDate"]')?.value === expected, date(45));
      } finally {
        await browser.close();
      }
    }
    await pool.query('DELETE FROM payflow.member WHERE "organizationId" = $1 AND "userId" = $2', [first, staff.id]);
    assert.equal((await request(detail, { cookie: staff.cookie })).status, 403);
  } finally {
    try {
      for (const table of ["audit_events", "dispute_history", "disputes", "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query(`DELETE FROM payflow.${table} WHERE organization_id IN (SELECT id FROM payflow.organizations WHERE slug = ANY($1))`, [slugs]);
      }
      await pool.query("DELETE FROM payflow.organizations WHERE slug = ANY($1)", [slugs]);
      await pool.query('DELETE FROM payflow."user" WHERE email = ANY($1)', [emails]);
    } finally {
      await pool.end();
    }
  }
});
