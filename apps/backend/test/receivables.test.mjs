import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { invoiceInput } from "../dist/modules/invoices/invoice-input.js";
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
      for (const table of ["audit_events", "reminder_drafts", "collection_runs", "dispute_history", "disputes", "payment_allocations", "payments",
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
});

async function createInvoice(prefix, cookie, customerId, number, issued = true) {
  const endpoint = `${prefix}/invoices`;
  const created = await (await call(endpoint, 201, { method: "POST", cookie,
    body: { customerId, number, dueDate: "2026-12-31", items: [line] },
  })).json();
  if (issued) await call(`${endpoint}/${created.id}/issue`, 200, { method: "POST", cookie });
  return created.id;
}

test("live Groq drafts and saves a reminder through the organization API", {
  skip: process.env.PAYFLOW_TEST_LIVE_GROQ !== "1", timeout: 120_000,
}, async () => {
  await fixture(async ({ pool, cookie, prefix }) => {
    const recipient = "billing@example.test";
    const customer = await (await call(`${prefix}/customers`, 201, { method: "POST", cookie,
      body: { name: "Synthetic Machine Parts", email: recipient } })).json();
    const invoiceId = await createInvoice(prefix, cookie, customer.id, "LIVE-GROQ-1");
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
