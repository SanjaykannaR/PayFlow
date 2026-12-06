import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Pool } from "pg";
import { authorizeFixture, createApprovalReviewer, removeApprovalAccount } from "./approval-fixture.mjs";
import { bankCsv, normalizeStatement } from "../dist/modules/reconciliation/bank-csv.js";
import { rankMatches } from "../dist/modules/reconciliation/matching-engine.js";

const origin = new URL(process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3001").origin;
const mapping = { source: "Operating account", date: "Date", amount: "Amount", reference: "Ref",
  description: "Narration", direction: "Direction", dateFormat: "dmy" };
const filePath = fileURLToPath(new URL("./fixtures/synthetic-bank-statement.csv", import.meta.url));
const synthetic = await readFile(filePath, "utf8");

async function request(path, status, { body, cookie, key, base = origin, multipart } = {}) {
  const response = await fetch(new URL(path, base), {
    method: body || multipart ? "POST" : "GET", headers: {
      Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(key ? { "Idempotency-Key": key } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: multipart ?? (body ? JSON.stringify(body) : undefined),
  });
  if (status !== undefined) assert.equal(response.status, status, await response.clone().text());
  return response;
}

async function fixture(run) {
  assert.ok(process.env.DATABASE_URL, "Use a disposable PostgreSQL database");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const suffix = randomUUID();
  const email = "reconciliation-" + suffix + "@example.test";
  const slugs = ["reconciliation-" + suffix, "other-" + suffix];
  let reviewer;
  try {
    const signup = await request("/api/auth/sign-up/email", 200, { body: { name: "Reconciliation Owner", email, password: "Test-" + suffix } });
    const cookie = signup.headers.getSetCookie().map((value) => value.split(";")[0]).find((value) => value.startsWith("payflow.session_token="));
    assert.ok(cookie);
    const json = async (path, status = 200, body, key) => (await request(path, status, { cookie, body, key })).json();
    const [org, other] = await Promise.all(slugs.map((slug) => json("/api/auth/organization/create", 200, { slug, name: slug })));
    const prefix = "/api/v1/orgs/" + org.id;
    const otherPrefix = "/api/v1/orgs/" + other.id;
    const customer = await json(prefix + "/customers", 201, { name: "Pioneer Tools" });
    const makeInvoice = async (number, amountPaise, dueDate = "2026-11-06", customerId = customer.id) => {
      const draft = await json(prefix + "/invoices", 201, { customerId, number, dueDate, items: [
        { description: "Machined parts", quantity: 1, unitPricePaise: amountPaise },
      ] });
      return json(prefix + "/invoices/" + draft.id + "/issue", 200, {});
    };
    reviewer = await createApprovalReviewer(pool, org.id);
    await run({ pool, org, cookie, prefix, customer, otherPrefix, json, makeInvoice, reviewer });
  } finally {
    try {
      for (const table of ["audit_events", "reconciliation_events", "bank_transactions", "bank_imports", "payment_evidence",
        "payment_actions", "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id in (select id from payflow.organizations where slug=any($1))", [slugs]);
      }
      await pool.query("delete from payflow.organizations where slug=any($1)", [slugs]);
      await pool.query('delete from payflow."user" where email=$1', [email]);
      await removeApprovalAccount(pool, reviewer);
    } finally { await pool.end(); }
  }
}

function statementForm(csv, fields = mapping) {
  const form = new FormData();
  form.set("file", new Blob([csv], { type: "text/csv" }), "bank.csv");
  if (fields) form.set("mapping", JSON.stringify(fields));
  return form;
}

test("statement parsing normalizes quoted dates, exact paise, direction, and overlap fingerprints", () => {
  const result = normalizeStatement(bankCsv({ buffer: Buffer.from("\ufeff" + synthetic) }), JSON.stringify(mapping), "2026-12-06");
  assert.equal(result.rows[0].postedOn, "2026-11-06");
  assert.equal(result.rows[3].amountPaise, 425n);
  assert.equal(result.rows[4].amountPaise, -935n);
  assert.equal(result.rows[0].fingerprint, result.rows[5].fingerprint);
  assert.match(result.rows[1].description, /Pioneer Tools,/);
  const raw = 'When,Value\n11/06/2026,"INR 1,20,345.09"\n11/07/2026,(12.01)\n11/09/2026,4.205\n02/30/2026,5';
  const fields = JSON.stringify({ source: "Savings", date: "When", amount: "Value", dateFormat: "mdy" });
  const parsed = normalizeStatement(bankCsv({ buffer: Buffer.from(raw) }), fields, "2026-12-06");
  assert.deepEqual(parsed.rows.map(({ postedOn, amountPaise }) => [postedOn, amountPaise]), [["2026-11-06", 12034509n], ["2026-11-07", -1201n]]);
  assert.deepEqual(parsed.errors.map((row) => row.rowNumber), [4, 5]);
  const bankSplit = normalizeStatement(bankCsv({ buffer: Buffer.from("Date,Deposit,Withdrawal\n2026-11-01,12.32,0.00\n2026-11-02,,1.99\n2026-11-03,10,10") }),
    JSON.stringify({ source: "Savings", date: "Date", credit: "Deposit", debit: "Withdrawal", dateFormat: "iso" }), "2026-12-06");
  assert.deepEqual(bankSplit.rows.map((row) => row.amountPaise), [1232n, -199n]);
  assert.equal(bankSplit.errors[0].rowNumber, 4);
  assert.throws(() => bankCsv({ buffer: Buffer.from([0xff, 0xff]) }), { status: 400 });
});

test("matching ranks existing receipts, exact splits, and partials with stable explanations", () => {
  const base = { customer: "Pioneer", customerId: "p", nameMatch: true, dateDistance: 1, referenceMatch: true };
  const payment = { ...base, kind: "payment", id: "existing", label: "R1", amountPaise: "100" };
  const candidates = [payment, { ...base, kind: "invoice", id: "a", label: "A", amountPaise: "40" },
    { ...base, kind: "invoice", id: "b", label: "B", amountPaise: "60" },
    { ...base, kind: "invoice", id: "c", label: "C", amountPaise: "120" },
    { ...base, customerId: "foreign", kind: "invoice", id: "d", label: "D", amountPaise: "60" },
    { ...base, kind: "invoice", id: "weak", label: "Weak", amountPaise: "150", referenceMatch: false, nameMatch: false }];
  const result = rankMatches(100n, candidates);
  assert.equal(result[0].kind, "link");
  assert.ok(result[0].reasons.includes("Exact transaction reference"));
  assert.ok(result.some((entry) => entry.breakdown?.length === 2));
  assert.ok(result.some((entry) => entry.breakdown?.[0]?.invoiceId === "c" && entry.breakdown[0].amountPaise === "100"));
  assert.ok(result.every((entry) => entry.breakdown?.every((part) => !["d", "weak"].includes(part.invoiceId)) ?? true));
  assert.ok(!rankMatches(100n, candidates, new Set([result[0].id])).some((entry) => entry.id === result[0].id));
});

test("bank imports and reconciliation preserve balances, payment identity, authorization and audit history", async () => {
  await fixture(async ({ pool, org, cookie, prefix, customer, otherPrefix, json, makeInvoice, reviewer }) => {
    const endpoint = prefix + "/reconciliation";
    const exact = await makeInvoice("INV-EXACT", "3000");
    const [splitA, splitB, partial] = await Promise.all([makeInvoice("INV-SPLIT-A", "1500"), makeInvoice("INV-SPLIT-B", "2500"),
      makeInvoice("INV-PARTIAL", "1500", "2026-11-09")]);
    const existing = await json(prefix + "/payments/record", 201, { customerId: customer.id, method: "upi",
      receivedOn: "2026-11-08", amountPaise: "9123", transactionReference: "UPI-EXIST" }, randomUUID());
    const upload = (kind, csv, status, fields) => request(endpoint + "/" + kind, status,
      { cookie, multipart: statementForm(csv, fields) }).then((response) => response.json());
    const totals = () => json(endpoint + "/dashboard");
    const view = (id) => json(endpoint + "/transactions/" + id);
    const action = async (id, body, status = 200, key = randomUUID()) => {
      const result = await json(endpoint + "/transactions/" + id + "/actions", status, body, key);
      if (!result.approvalRequestId) return result;
      const approved = await authorizeFixture(pool, prefix, result.approvalRequestId, reviewer);
      assert.equal(approved.status, "executed", approved.outcome);
      return view(id);
    };
    const balance = async (id) => (await json(prefix + "/invoices/" + id)).balancePaise;

    assert.deepEqual((await upload("inspect", synthetic, 200, null)).columns, ["Date", "Amount", "Ref", "Narration", "Direction"]);
    const malformed = synthetic + "31/02/2026,1,BANK-BAD,Bad date,CR\n";
    assert.equal((await upload("preview", malformed, 200)).errors[0].rowNumber, 8);
    await upload("imports", malformed, 400);
    assert.equal((await totals()).imported, 0);
    const preview = await upload("preview", synthetic, 200);
    assert.equal(preview.rows.filter((row) => row.duplicate).length, 1);
    assert.equal((await totals()).imported, 0);
    const batches = await Promise.all([upload("imports", synthetic, 201), upload("imports", synthetic, 201)]);
    assert.equal(batches[0].id, batches[1].id);
    assert.equal(batches.filter((item) => item.replayed).length, 1);
    assert.deepEqual(await totals(), { imported: 6, matched: 0, unmatched: 5, duplicates: 1, excluded: 0, unreconciledPaise: "16548", suggested: 4 });
    const rows = (await json(endpoint + "/transactions?limit=20")).items;
    const byReference = (ref) => rows.find((row) => row.reference === ref && row.status === "unmatched");
    const bankExact = byReference("BANK-EXACT");
    const bankSplit = byReference("BANK-SPLIT");
    const bankExisting = byReference("UPI-EXIST");
    const bankPartial = byReference("BANK-PART");
    const bankFee = byReference("BANK-FEE");
    const duplicate = rows.find((row) => row.status === "duplicate");
    assert.equal(duplicate.duplicateOf, bankExact.id);
    const overlap = synthetic.split("\n").slice(0, 2).join("\n");
    assert.equal((await upload("imports", overlap, 201)).duplicates, 1);
    assert.equal((await json(otherPrefix + "/reconciliation/dashboard")).imported, 0);
    await json(otherPrefix + "/reconciliation/transactions/" + bankExact.id, 404);
    await request("/api/v1/orgs/" + randomUUID() + "/reconciliation/dashboard", 403, { cookie });
    await action(duplicate.id, { kind: "link", paymentId: existing.id }, 409);
    await action(bankFee.id, { kind: "link", paymentId: existing.id }, 409);

    const existingChoice = (await view(bankExisting.id)).suggestions[0];
    assert.equal(existingChoice.paymentId, existing.id);
    assert.ok(existingChoice.reasons.includes("Exact transaction reference"));
    const blockedDuplicate = await action(bankExisting.id, { kind: "allocate",
      allocations: [{ invoiceId: exact.id, amountPaise: "9123" }] }, 409);
    assert.match(blockedDuplicate.message, /existing receipt/);
    const linked = await action(bankExisting.id, { kind: "confirm", suggestionId: existingChoice.id });
    assert.equal(linked.paymentId, existing.id);
    assert.equal(linked.createdPayment, false);
    await json(prefix + "/payments/" + existing.id + "/reverse", 409, { reason: "Must unmatch first" }, randomUUID());
    await action(bankExisting.id, { kind: "unmatch", note: "Review the existing link" });
    assert.equal((await json(prefix + "/payments/" + existing.id)).status, "unallocated");
    const otherDeposit = await upload("imports",
      "Date,Amount,Ref,Narration,Direction\n09/11/2026,91.23,UPI-OTHER,Pioneer Tools,CR\n", 201);
    const [competing] = (await json(endpoint + "/transactions?q=UPI-OTHER")).items;
    assert.equal(otherDeposit.imported, 1);
    assert.ok(competing);
    const linkRace = await Promise.all([bankExisting.id, competing.id].map((id) => request(
      endpoint + "/transactions/" + id + "/actions", undefined,
      { cookie, key: randomUUID(), body: { kind: "link", paymentId: existing.id } })));
    assert.deepEqual(linkRace.map((res) => res.status).sort(), [200, 409]);

    const exactChoice = (await view(bankExact.id)).suggestions.find((choice) => choice.breakdown?.some((part) => part.invoiceId === exact.id));
    assert.ok(exactChoice.reasons.includes("Exact invoice reference"));
    const confirm = { kind: "confirm", suggestionId: exactChoice.id };
    const confirmKey = randomUUID();
    const [matched, replay] = await Promise.all([action(bankExact.id, confirm, 200, confirmKey), action(bankExact.id, confirm, 200, confirmKey)]);
    assert.equal(matched.paymentId, replay.paymentId);
    assert.equal(await balance(exact.id), "0");
    await action(bankExact.id, { kind: "note", note: "Changed payload" }, 409, confirmKey);
    await json(prefix + "/payments/record", 409, { customerId: customer.id, method: "upi", receivedOn: bankExact.postedOn,
      amountPaise: "3000", transactionReference: "bank-exact" }, randomUUID());
    await pool.query('update payflow.member set role=$2 where "organizationId"=$1', [org.id, "member"]);
    await action(bankExact.id, { kind: "unmatch", note: "Unauthorized" }, 403);
    await upload("imports", synthetic, 403);
    await view(bankExact.id);
    await pool.query('update payflow.member set role=$2 where "organizationId"=$1', [org.id, "owner"]);
    const unmatched = await action(bankExact.id, { kind: "unmatch", note: "Restore original balance" });
    assert.equal(unmatched.status, "unmatched");
    assert.equal(await balance(exact.id), "3000");
    assert.equal((await json(prefix + "/payments/" + matched.paymentId)).status, "reversed");
    const corrected = await action(bankExact.id, confirm);
    assert.notEqual(corrected.paymentId, matched.paymentId);

    const splitChoice = (await view(bankSplit.id)).suggestions.find((entry) =>
      entry.breakdown?.some((row) => row.invoiceId === splitA.id) && entry.breakdown.some((row) => row.invoiceId === splitB.id));
    assert.ok(splitChoice.reasons.includes("Invoice balances sum exactly to the bank credit"));
    const secondCustomer = await json(prefix + "/customers", 201, { name: "Different Customer" });
    const unrelated = await makeInvoice("INV-OTHER-CUSTOMER", "2500", "2026-11-07", secondCustomer.id);
    await action(bankSplit.id, { kind: "allocate", allocations: [
      { invoiceId: splitA.id, amountPaise: "1500" }, { invoiceId: unrelated.id, amountPaise: "2500" },
    ] }, 409);
    assert.equal(await balance(splitA.id), "1500");
    assert.equal(await balance(unrelated.id), "2500");
    await action(bankSplit.id, { kind: "confirm", suggestionId: splitChoice.id });
    assert.deepEqual(await Promise.all([balance(splitA.id), balance(splitB.id)]), ["0", "0"]);

    const partialChoice = (await view(bankPartial.id)).suggestions.find((entry) => entry.breakdown?.[0]?.invoiceId === partial.id);
    assert.ok(partialChoice.reasons.includes("Credit fits within the outstanding invoice balance"));
    await action(bankPartial.id, { kind: "reject", suggestionId: partialChoice.id });
    await action(bankPartial.id, { kind: "confirm", suggestionId: partialChoice.id }, 409);
    const targets = await json(endpoint + "/transactions/" + bankPartial.id + "/targets?kind=invoice&q=INV-PARTIAL");
    assert.equal(targets.items[0].id, partial.id);
    await action(bankPartial.id, { kind: "allocate", allocations: [{ invoiceId: partial.id, amountPaise: "424" }] }, 409);
    await action(bankPartial.id, { kind: "allocate", allocations: [{ invoiceId: partial.id, amountPaise: "425" }] });
    assert.equal(await balance(partial.id), "1075");
    await action(bankFee.id, { kind: "exclude", note: "Non-receivable bank fee" });
    await action(bankFee.id, { kind: "restore", note: "Recheck classification" });
    await action(bankFee.id, { kind: "exclude", note: "Fee confirmed" });
    const note = await action(bankExact.id, { kind: "note", note: "Reviewed by finance" });
    assert.deepEqual(note.history.map((entry) => entry.kind), ["note", "matched", "unmatched", "matched"]);
    assert.deepEqual(note.history.map((entry) => entry.actor),
      ["Reconciliation Owner", "Synthetic Approver", "Synthetic Approver", "Synthetic Approver"]);
    const audit = await pool.query("select action,metadata from payflow.audit_events where organization_id=$1 and resource_id=$2", [org.id, bankExact.id]);
    assert.equal(audit.rows.length, 4);
    assert.ok(audit.rows.filter((row) => row.action === "reconciliation.matched")
      .every((row) => JSON.parse(row.metadata.suggestion).reasons.includes("Exact invoice reference")));
  });
});

test("finance reviews CSV import, match and unmatch through the responsive workspace", {
  skip: !process.env.TEST_FRONTEND_URL || process.env.PAYFLOW_TEST_RECONCILIATION_BROWSER !== "1",
}, async () => {
  await fixture(async ({ org, pool, cookie, prefix, json, makeInvoice, reviewer }) => {
    const invoice = await makeInvoice("INV-EXACT", "3000");
    await json("/api/auth/organization/set-active", 200, { organizationId: org.id });
    const { chromium } = await import("playwright");
    const channel = process.env.PAYFLOW_TEST_BROWSER_CHANNEL;
    const browser = await chromium.launch(channel ? { channel } : {});
    try {
      const frontend = process.env.TEST_FRONTEND_URL;
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const split = cookie.indexOf("=");
      await context.addCookies([{ url: frontend, name: cookie.slice(0, split), value: cookie.slice(split + 1), httpOnly: true }]);
      const page = await context.newPage();
      await page.goto(frontend + "/workspace/reconciliation");
      await page.getByText("Import bank statement", { exact: true }).click();
      await page.getByLabel("Bank statement CSV").setInputFiles(filePath);
      await page.getByLabel("Statement source").fill("Operating account");
      await page.getByLabel("Date format").selectOption("dmy");
      await page.getByRole("button", { name: "Preview statement" }).click();
      await page.getByRole("button", { name: "Import statement" }).click();
      await page.getByRole("button", { name: /BANK-EXACT.*Unmatched/ }).click();
      await page.getByText("Exact invoice reference", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Request match approval", exact: true }).click();
      await page.waitForURL("**/workspace/approvals/*");
      await page.getByRole("heading", { name: "Reconciliation proposal" }).waitFor();
      assert.equal((await json(prefix + "/invoices/" + invoice.id)).balancePaise, "3000");
      const matched = await authorizeFixture(pool, prefix, new URL(page.url()).pathname.split("/").at(-1), reviewer);
      assert.equal(matched.status, "executed");
      await page.getByRole("link", { name: "View bank transaction" }).click();
      await page.getByRole("link", { name: "Open matched payment" }).waitFor();
      assert.equal((await json(prefix + "/invoices/" + invoice.id)).balancePaise, "0");
      await page.getByLabel("Review action").selectOption("unmatch");
      await page.getByLabel("Reason", { exact: true }).fill("Correct the synthetic match");
      await page.getByRole("button", { name: "Request unmatch approval" }).click();
      await page.waitForURL("**/workspace/approvals/*");
      const unmatched = await authorizeFixture(pool, prefix, new URL(page.url()).pathname.split("/").at(-1), reviewer);
      assert.equal(unmatched.status, "executed");
      await page.getByRole("link", { name: "View bank transaction" }).click();
      await page.getByRole("region", { name: "Transaction review" }).getByText("Correct the synthetic match", { exact: true }).waitFor();
      assert.equal((await json(prefix + "/invoices/" + invoice.id)).balancePaise, "3000");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.setViewportSize({ width: 1440, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally { await browser.close(); }
  });
});
