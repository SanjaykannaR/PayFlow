import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { CollectionsService } from "../dist/modules/collections/collections.service.js";
import { DeliveryService } from "../dist/modules/collections/delivery.service.js";
import { RemindersService } from "../dist/modules/collections/reminders.service.js";
import { TenantAccess } from "../dist/modules/identity/tenant-access.js";
import { paymentInput } from "../dist/modules/payments/payment-input.js";
import { PaymentsService } from "../dist/modules/payments/payments.service.js";

test("delivery retries, tenant isolation, worker permissions, and provider reconciliation", async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const org = randomUUID();
  const actor = randomUUID();
  const customer = randomUUID();
  const headers = { origin: "http://localhost:3000" };
  const identity = { pool, trustedOrigins: [headers.origin], auth: { api: { getSession: async () => ({ user: { id: actor } }) } } };
  const collections = new CollectionsService(identity);
  const reminders = new RemindersService(new TenantAccess(identity));
  const payments = new PaymentsService(new TenantAccess(identity));
  let behavior = "sent";
  const calls = [];
  const delivery = new DeliveryService(identity, async (approval, messageId) => {
    calls.push({ recipient: approval.recipient, subject: approval.subject, messageId });
    return behavior;
  });
  try {
    await pool.query('INSERT INTO payflow."user" (id,name,email) VALUES ($1,$1,$2)', [actor, `${actor}@example.test`]);
    await pool.query("INSERT INTO payflow.organizations (id,name,slug) VALUES ($1,$2,$2)", [org, org]);
    await pool.query(`INSERT INTO payflow.member (id,"organizationId","userId",role) VALUES ($1,$2,$1,'owner')`, [actor, org]);
    async function intent(customerId = randomUUID()) {
      await pool.query("INSERT INTO payflow.customers (organization_id,id,name,email) VALUES ($1,$2,'Synthetic','billing@example.test') ON CONFLICT DO NOTHING",
        [org, customerId]);
      const invoice = randomUUID();
      await pool.query(`INSERT INTO payflow.invoices (organization_id,id,customer_id,number,status,due_date,total_paise,balance_paise,issued_at)
        VALUES ($1,$2,$3,$4,'issued','2026-12-30',100,100,now())`, [org, invoice, customerId, invoice]);
      const run = await collections.startRun(headers, org, invoice);
      const draft = await collections.call(`Bearer ${run.capability}`, "save_reminder_draft", { subject: "Synthetic", body: "Reminder" });
      const approval = await reminders.approve(headers, org, draft.draftId, 1);
      const key = randomUUID();
      const send = () => delivery.submit(headers, org, draft.draftId, approval.approvalId, key);
      const [one, two] = await Promise.all([send(), send()]);
      assert.deepEqual(one, two);
      return { organizationId: org, deliveryId: one.deliveryId, invoice, draftId: draft.draftId, approvalId: approval.approvalId };
    }
    const first = await intent(customer);
    const { deliveryId } = first;
    await assert.rejects(delivery.submit(headers, org, first.draftId, first.approvalId, randomUUID()), { status: 409 });
    await delivery.process({ organizationId: randomUUID(), deliveryId });
    assert.equal(calls.length, 0);
    await Promise.all([delivery.process({ organizationId: org, deliveryId }), delivery.process({ organizationId: org, deliveryId })]);
    const sent = await delivery.status({}, org, deliveryId);
    assert.equal(sent.status, "sent");
    assert.deepEqual(calls, [{ recipient: "billing@example.test", subject: "Synthetic", messageId: sent.messageId }]);
    const tooSoon = await intent(customer);
    await delivery.process(tooSoon);
    assert.equal((await delivery.status({}, org, tooSoon.deliveryId)).status, "blocked");
    assert.equal(calls.length, 1);

    const revoked = await intent();
    const revertRole = (role) => pool.query("UPDATE payflow.member SET role=$2 WHERE id=$1", [actor, role]);
    await revertRole("member");
    await delivery.process({ organizationId: org, deliveryId: revoked.deliveryId });
    await revertRole("owner");
    assert.equal((await delivery.status({}, org, revoked.deliveryId)).status, "blocked");

    const paid = await intent();
    const settlement = await payments.record(headers, org, paymentInput({
      receivedOn: new Date().toISOString().slice(0, 10), amountPaise: "100",
      allocations: [{ invoiceId: paid.invoice, amountPaise: "100" }],
    }, randomUUID()));
    await payments.change(headers, org, settlement.id, randomUUID(), { kind: "reverse", reason: "Synthetic bank return" });
    await delivery.process({ organizationId: org, deliveryId: paid.deliveryId });
    assert.equal((await delivery.status({}, org, paid.deliveryId)).status, "blocked");
    const disputed = await intent();
    await pool.query("INSERT INTO payflow.disputes (organization_id,invoice_id,reason) VALUES ($1,$2,'Synthetic')", [org, disputed.invoice]);
    await delivery.process({ organizationId: org, deliveryId: disputed.deliveryId });
    assert.equal((await delivery.status({}, org, disputed.deliveryId)).status, "blocked");
    const invalidated = await intent();
    await pool.query("UPDATE payflow.reminder_approvals SET invalidated_at=now() WHERE organization_id=$1 AND id=$2",
      [org, invalidated.approvalId]);
    await delivery.process({ organizationId: org, deliveryId: invalidated.deliveryId });
    assert.equal((await delivery.status({}, org, invalidated.deliveryId)).status, "blocked");
    assert.equal(calls.length, 1);

    behavior = "uncertain";
    const ambiguous = await intent();
    const job = { organizationId: org, deliveryId: ambiguous.deliveryId };
    await delivery.process(job);
    await delivery.process(job);
    assert.equal((await delivery.status({}, org, job.deliveryId)).status, "uncertain");
    assert.equal(calls.length, 2);
    await delivery.reconcile(headers, org, job.deliveryId, "not_delivered", "provider-case-1");
    await delivery.process(job);
    assert.equal((await delivery.status({}, org, job.deliveryId)).status, "failed");
    assert.equal(calls.length, 2);

    const crashed = await intent();
    await pool.query(`UPDATE payflow.reminder_deliveries SET status='sending',updated_at=now()-interval '3 minutes'
      WHERE organization_id=$1 AND id=$2`, [org, crashed.deliveryId]);
    await delivery.process({ organizationId: org, deliveryId: crashed.deliveryId });
    assert.equal((await delivery.status({}, org, crashed.deliveryId)).status, "uncertain");
    assert.equal(calls.length, 2);
  } finally {
    try {
      for (const table of ["audit_events", "reminder_delivery_attempts", "reminder_deliveries", "reminder_approvals",
        "reminder_draft_history", "reminder_drafts", "collection_runs", "disputes", "payment_actions",
        "payment_allocations", "payments", "invoices", "customers", "organizations"]) {
        await pool.query(`DELETE FROM payflow.${table} WHERE ${table === "organizations" ? "id" : "organization_id"}=$1`, [org]);
      }
      await pool.query('DELETE FROM payflow."user" WHERE id=$1', [actor]);
    } finally { await pool.end(); }
  }
});
