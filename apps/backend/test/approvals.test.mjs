import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { ApprovalService } from "../dist/modules/approvals/approval-service.js";
import { decisionInput } from "../dist/modules/approvals/approval-service.js";
import { DeliveryService } from "../dist/modules/collections/delivery.service.js";
import { addApprovalMember, approvalAccount, approvalApi, removeApprovalAccount } from "./approval-fixture.mjs";

const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

test("approval decisions require current versions, supported actions and reasons", () => {
  assert.throws(() => decisionInput({ kind: "reject", version: 1 }), { status: 400 });
  assert.throws(() => decisionInput({ kind: "approve", version: 0 }), { status: 400 });
  assert.throws(() => decisionInput({ kind: "execute", version: 1 }), { status: 400 });
  assert.throws(() => decisionInput({ kind: "approve", version: 1, subject: "Injected change" }), { status: 400 });
});

async function fixture(run) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const accounts = [];
  const orgs = [];
  try {
    for (const name of ["Approval Owner", "Finance Reviewer", "Finance Member", "Outside Manager"]) accounts.push(await approvalAccount(name));
    const [owner, reviewer, member, outsider] = accounts;
    const as = (actor, path, status = 200, body, key = body === undefined ? undefined : randomUUID()) =>
      approvalApi(path, status, { cookie: actor.cookie, body, key });
    for (const actor of [owner, outsider]) orgs.push(await as(actor, "/api/auth/organization/create", 200,
      { slug: "approval-" + randomUUID(), name: "Synthetic Receivables" }));
    const [org, other] = orgs;
    await addApprovalMember(pool, org.id, reviewer);
    await addApprovalMember(pool, org.id, member, "member");
    const prefix = "/api/v1/orgs/" + org.id;
    const center = prefix + "/approval-requests";
    const post = (path, body, status = 201, key) => as(owner, path, status, body, key);
    const customer = await post(prefix + "/customers", { name: "Synthetic Bearings", email: "invoice@example.test" });
    const newInvoice = async () => {
      const draft = await post(prefix + "/invoices", { customerId: customer.id, number: "TEST-" + randomUUID().slice(0, 8),
        dueDate: day, items: [{ description: "Synthetic services", quantity: 1, unitPricePaise: "10000" }] });
      return post(prefix + "/invoices/" + draft.id + "/issue", {}, 200);
    };
    const pay = (invoice, amount) => post(prefix + "/payments/record", { customerId: customer.id, method: "cash", receivedOn: day,
      amountPaise: amount, allocations: [{ invoiceId: invoice.id, amountPaise: amount }] });
    const request = (payment, status = 202, body = { reason: "Bank returned credit" }, key) =>
      post(prefix + "/payments/" + payment.id + "/reverse", body, status, key);
    const detail = (id) => as(owner, center + "/" + id);
    const decide = (actor, id, kind, fields = {}, status = 200, key) =>
      as(actor, center + "/" + id + "/decision", status, { kind, version: 1, ...fields }, key);
    await run({ pool, org, other, owner, reviewer, member, outsider, prefix, center, as, post, customer, newInvoice, pay,
      request, detail, decide, worker: new ApprovalService({ pool }) });
  } finally {
    try {
      const ids = orgs.map((org) => org.id);
      for (const table of ["approval_requests", "audit_events", "reconciliation_events", "bank_transactions", "bank_imports",
        "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals", "reminder_draft_history", "reminder_drafts",
        "collection_runs", "dispute_history", "disputes", "payment_actions", "payment_allocations", "payments", "invoice_items", "invoices", "customers"]) {
        await pool.query("delete from payflow." + table + " where organization_id=any($1)", [ids]);
      }
      await pool.query("delete from payflow.organizations where id=any($1)", [ids]);
      for (const actor of accounts) await removeApprovalAccount(pool, actor);
    } finally { await pool.end(); }
  }
}

test("payment reversal has tenant and role checks, two-person review, and exactly one queued execution", () => fixture(async ({
  pool, org, other, owner, reviewer, member, outsider, prefix, center, as, newInvoice, pay, request, detail, decide, worker,
}) => {
  const invoice = await newInvoice();
  const payment = await pay(invoice, "10000");
  const key = randomUUID();
  const results = await Promise.all([request(payment, 202, undefined, key), request(payment, 202, undefined, key)]);
  const { approvalRequestId: id } = results[0];
  assert.equal(results[1].approvalRequestId, id);
  await request(payment, 409, { reason: "Changed" }, key);
  assert.equal((await as(owner, center + "/pending-count")).count, 1);
  assert.equal((await as(owner, center + "?type=payment_reversal&status=pending")).items[0].id, id);
  assert.equal((await detail(id)).amountPaise, "10000");
  await as(member, center, 403);
  await as(outsider, center + "/" + id, 403);
  await as(outsider, "/api/v1/orgs/" + other.id + "/approval-requests/" + id, 404);
  await decide(member, id, "approve", {}, 403);
  await decide(owner, id, "approve", {}, 403);
  await decide(owner, id, "reassign", { assignee: member.id }, 403);
  await decide(owner, id, "reassign", { assignee: outsider.id }, 403);
  await decide(owner, id, "reassign", { assignee: reviewer.id });
  assert.equal((await detail(id)).assignedTo, reviewer.id);
  await decide(reviewer, id, "approve", { version: 2 }, 409);
  const decisionKey = randomUUID();
  const approvals = await Promise.all([decide(reviewer, id, "approve", {}, 200, decisionKey), decide(reviewer, id, "approve", {}, 200, decisionKey)]);
  assert.ok(approvals.every((approval) => approval.status === "approved"));
  assert.equal((await as(owner, prefix + "/invoices/" + invoice.id)).balancePaise, "0");
  assert.equal((await as(owner, center + "/pending-count")).count, 0);
  await Promise.all([worker.runDue(), worker.runDue(), new ApprovalService({ pool }).runDue()]);
  const done = await detail(id);
  assert.equal(done.status, "executed");
  assert.equal(done.approvedBy, reviewer.id);
  assert.deepEqual(done.history.map((event) => event.action), ["requested", "reassign", "approve", "executing", "executed"]);
  const { rows: [audit] } = await pool.query("select count(*)::int from payflow.payment_actions where organization_id=$1 and payment_id=$2 and kind='reverse'", [org.id, payment.id]);
  assert.equal(audit.count, 1);
  assert.equal((await as(owner, prefix + "/invoices/" + invoice.id)).balancePaise, "10000");
}));

test("approval changes, cancellations, expiry and worker freshness checks preserve financial state", () => fixture(async ({
  pool, org, owner, reviewer, prefix, center, as, post, customer, newInvoice, pay, request, detail, decide, worker,
}) => {
  const invoice = await newInvoice();
  const payment = await pay(invoice, "5000");
  const { approvalRequestId: id } = await request(payment);
  await decide(reviewer, id, "reject", {}, 400);
  await decide(reviewer, id, "request_changes", { reason: "Clarify the returned transfer" });
  await decide(reviewer, id, "resubmit", {}, 403);
  await decide(owner, id, "resubmit", { reason: "Bank receipt shows a rejected credit" });
  assert.equal((await detail(id)).version, 2);
  await decide(reviewer, id, "approve", { version: 2 });
  await pay(invoice, "1000");
  await worker.runDue();
  assert.equal((await detail(id)).status, "failed");
  assert.match((await detail(id)).outcome, /underlying action changed/);
  assert.equal((await as(owner, prefix + "/invoices/" + invoice.id)).balancePaise, "4000");

  const workflow = () => post(center, { type: "workflow", resourceId: customer.id, reason: "Review collection terms" });
  const { approvalRequestId: rejected } = await workflow();
  await decide(reviewer, rejected, "reject", { reason: "Customer requested ordinary email" });
  const { approvalRequestId: cancelled } = await workflow();
  await decide(reviewer, cancelled, "approve");
  await decide(owner, cancelled, "cancel");
  await worker.runDue();
  assert.equal((await detail(cancelled)).status, "cancelled");
  const { approvalRequestId: expired } = await workflow();
  await pool.query("update payflow.approval_requests set expires_at=clock_timestamp()-interval '1 second' where id=$1", [expired]);
  await decide(reviewer, expired, "approve", {}, 409);
  await worker.runDue();
  assert.equal((await detail(expired)).status, "expired");

  const { approvalRequestId: revoked } = await workflow();
  await decide(reviewer, revoked, "approve");
  await pool.query('update payflow.member set role=$1 where "organizationId"=$2 and "userId"=$3', ["member", org.id, reviewer.id]);
  await worker.runDue();
  assert.equal((await detail(revoked)).status, "failed");
  assert.equal((await as(owner, prefix + "/customers/" + customer.id)).collectionPreference, "email");
  await pool.query('update payflow.member set role=$1 where "organizationId"=$2 and "userId"=$3', ["admin", org.id, reviewer.id]);
  const { approvalRequestId: valid } = await workflow();
  await decide(reviewer, valid, "approve");
  await worker.runDue();
  assert.equal((await detail(valid)).status, "executed");
  assert.equal((await as(owner, prefix + "/customers/" + customer.id)).collectionPreference, "paused");
}));

test("an eligible reminder saved before the Approval Center can be reviewed and delivered", () => fixture(async ({
  pool, org, owner, prefix, center, as, post, newInvoice, detail, decide, worker,
}) => {
  const invoice = await newInvoice();
  const run = randomUUID();
  const draft = randomUUID();
  await pool.query(`insert into payflow.collection_runs
    (organization_id,id,invoice_id,actor_id,capability_hash,expires_at,finished_at)
    values ($1,$2,$3,$4,$5,now(),now())`, [org.id, run, invoice.id, owner.id, "0".repeat(64)]);
  await pool.query(`insert into payflow.reminder_drafts
    (organization_id,id,run_id,recipient,subject,body,balance_at_draft,tone)
    values ($1,$2,$3,'invoice@example.test','Synthetic formal reminder','Please review the invoice.',10000,'formal')`, [org.id, draft, run]);
  const list = await as(owner, center);
  assert.equal(list.dashboard.pending, 1);
  assert.equal(list.legacy[0].id, draft);
  await post(prefix + "/reminder-drafts/" + draft + "/approve", { revision: 1 }, 409);
  const { approvalRequestId: id } = await post(center, { type: "formal_communication", resourceId: draft });
  assert.equal((await as(owner, center)).legacy.length, 0);
  await decide(owner, id, "approve");
  await worker.runDue();
  const queued = await detail(id);
  assert.equal(queued.status, "executing");
  const adapter = new DeliveryService({ pool }, async (grant) => {
    assert.equal(grant.subject, "Synthetic formal reminder");
    return "sent";
  });
  await adapter.process({ organizationId: org.id, deliveryId: queued.deliveryId });
  const deadline = Date.now() + 5_000;
  let approval;
  do {
    // The Redis worker can claim the same delivery before the test adapter.
    await worker.runDue();
    approval = await detail(id);
    if (approval.status !== "executing") break;
    await delay(50);
  } while (Date.now() < deadline);
  assert.equal(approval.status, "executed");
}));
