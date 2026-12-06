import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { and, eq, sql } from "@payflow/db/queries";
import { bankTransactions, customers, invoices, paymentActions, paymentAllocations, paymentEvidence, payments } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import type { invoiceFile } from "../invoices/invoice-records.js";
import { findInvoice, invoiceScope } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import { paymentDashboard, paymentDetail, paymentDirectory } from "./payment-directory.js";
import { allocationPayload, allocationTotal, paymentHash, type allocationsInput, type directoryInput, type paymentInput } from "./payment-input.js";
import { submitApproval } from "../approvals/approval-store.js";

type Headers = IncomingMessage["headers"];
type Payment = typeof payments.$inferSelect;
type Allocations = ReturnType<typeof allocationsInput>;
const paymentScope = (org: string, id: string) => and(eq(payments.organizationId, org), eq(payments.id, id));
const evidenceScope = (org: string, id: string) => and(eq(paymentEvidence.organizationId, org), eq(paymentEvidence.paymentId, id));
const evidenceMetadata = { id: paymentEvidence.id, name: paymentEvidence.name, mediaType: paymentEvidence.mediaType,
  size: paymentEvidence.size, createdAt: paymentEvidence.createdAt };
const today = () => new Date().toISOString().slice(0, 10);

export async function lockPayment(tx: Transaction, org: string, id: string) {
  const [payment] = await tx.select().from(payments).where(paymentScope(org, id)).for("update");
  if (!payment) throw new NotFoundException("Payment not found");
  return payment;
}

async function applied(tx: Transaction, org: string, id: string) {
  const { rows } = await tx.execute<{ invoiceId: string; amountPaise: string }>(
    sql`select invoice_id as "invoiceId",sum(amount_paise)::text as "amountPaise"
      from payflow.payment_allocations where organization_id=${org} and payment_id=${id} group by invoice_id order by invoice_id`);
  return rows.map((row) => ({ ...row, amountPaise: BigInt(row.amountPaise) }));
}

async function applyAllocations(tx: Transaction, payment: Payment, allocations: Allocations, effectiveOn: string | null) {
  const org = payment.organizationId;
  for (const { invoiceId, amountPaise } of allocations) {
    const invoice = await findInvoice(tx, org, invoiceId, true);
    if (invoice.customerId !== payment.customerId) throw new ConflictException("Invoices must belong to the same customer");
    if (invoice.status !== "issued") throw new ConflictException("Payments require issued invoices");
    if (amountPaise > invoice.balancePaise) throw new ConflictException("Allocation exceeds invoice balance");
    const balancePaise = invoice.balancePaise - amountPaise;
    await tx.update(invoices).set({ balancePaise, updatedAt: sql`clock_timestamp()`,
      ...(balancePaise === 0n ? { paymentSettledAt: sql`clock_timestamp()` } : {}),
    }).where(invoiceScope(org, invoiceId));
  }
  if (allocations.length) await tx.insert(paymentAllocations).values(allocations.map((entry) => ({
    ...entry, organizationId: org, paymentId: payment.id, effectiveOn,
  })));
}

export async function lockReceiptRecording(tx: Transaction, org: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"receipts:" + org},0))`);
}

export async function recordPayment(tx: Transaction, org: string, actorId: string, input: ReturnType<typeof paymentInput>) {
  const { allocations, customerId, ...fields } = input;
  await lockReceiptRecording(tx, org);
  const [existing] = await tx.select().from(payments)
    .where(and(eq(payments.organizationId, org), eq(payments.idempotencyKey, input.idempotencyKey))).for("update");
  if (existing) {
    if (existing.requestHash !== input.requestHash) throw new ConflictException("Idempotency key payload differs");
    return existing;
  }
  if (customerId && input.receivedOn > today()) throw new BadRequestException("Payment date cannot be in the future");
  const customer = customerId ?? (await findInvoice(tx, org, allocations[0].invoiceId)).customerId;
  const [verified] = await tx.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.organizationId, org), eq(customers.id, customer))).for("key share");
  if (!verified) throw new NotFoundException("Customer not found");
  const { rows: [matched] } = await tx.execute(sql`
    select b.id from payflow.bank_transactions b
    join payflow.payments p on p.organization_id=b.organization_id and p.id=b.payment_id
    where b.organization_id=${org} and b.status='matched' and (
      lower(b.reference)=lower(${input.transactionReference}) or
      ((b.reference is null or ${input.transactionReference}::text is null)
        and p.customer_id=${customer} and b.posted_on=${input.receivedOn} and b.amount_paise=${String(input.amountPaise)}::bigint)
    ) limit 1`);
  if (matched) throw new ConflictException("This bank transaction already has a reconciled payment");
  const [payment] = await tx.insert(payments).values({ ...fields, organizationId: org, customerId: customer, recordedBy: actorId })
    .onConflictDoNothing().returning();
  if (!payment) throw new ConflictException("Transaction reference already recorded for this method");
  await applyAllocations(tx, payment, allocations, null);
  await recordEvent(tx, { organizationId: org, actorId, action: "payment.recorded", resourceId: payment.id,
    metadata: { amountPaise: String(payment.amountPaise), allocationCount: String(allocations.length), customerId: customer } });
  return payment;
}

type PaymentOperation = { kind: "allocate"; allocations: Allocations } | { kind: "reverse"; reason: string };

export async function changePayment(tx: Transaction, org: string, actorId: string, id: string, key: string,
  operation: PaymentOperation, reconciliationId?: string) {
  const { kind } = operation;
  const requestHash = paymentHash([id, kind === "reverse" ? operation.reason : allocationPayload(operation.allocations)]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${["payment", org, kind, key].join(":")},0))`);
  const payment = await lockPayment(tx, org, id);
  const [replay] = await tx.select().from(paymentActions).where(and(eq(paymentActions.organizationId, org),
    eq(paymentActions.kind, kind), eq(paymentActions.idempotencyKey, key)));
  if (replay) {
    if (replay.requestHash !== requestHash) throw new ConflictException("Idempotency key payload differs");
    return;
  }
  const [reversal] = await tx.select({ kind: paymentActions.kind }).from(paymentActions).where(and(
    eq(paymentActions.organizationId, org), eq(paymentActions.paymentId, id), eq(paymentActions.kind, "reverse")));
  if (reversal) throw new ConflictException("Payment has been reversed");
  const previous = await applied(tx, org, id);
  const allocated = allocationTotal(previous);
  if (kind === "allocate") {
    if (allocationTotal(operation.allocations) > payment.amountPaise - allocated) {
      throw new ConflictException("Allocation exceeds available customer credit");
    }
    await applyAllocations(tx, payment, operation.allocations, today());
  } else {
    const [matched] = await tx.select({ id: bankTransactions.id }).from(bankTransactions)
      .where(and(eq(bankTransactions.organizationId, org), eq(bankTransactions.paymentId, id)));
    if (matched && matched.id !== reconciliationId) {
      throw new ConflictException("Unmatch the bank transaction before reversing this payment");
    }
    if (payment.receivedOn > today()) throw new ConflictException("Payment date is after the reversal date");
    for (const allocation of previous) {
      const invoice = await findInvoice(tx, org, allocation.invoiceId, true);
      if (invoice.status !== "issued" && invoice.status !== "written_off") throw new ConflictException("Invoice cannot be reopened");
      // Previously written-off amounts stay written off. Only reversed cash becomes due again.
      await tx.update(invoices).set({ balancePaise: invoice.balancePaise + allocation.amountPaise,
        ...(invoice.status === "written_off" ? { status: "issued" as const, closedAt: null, closureReason: null } : {}),
        updatedAt: sql`clock_timestamp()` }).where(invoiceScope(org, invoice.id));
    }
  }
  await tx.insert(paymentActions).values({ organizationId: org, paymentId: id, kind, requestHash,
    idempotencyKey: key, actorId, reason: kind === "reverse" ? operation.reason : null, createdAt: sql`clock_timestamp()` });
  await recordEvent(tx, { organizationId: org, actorId, resourceId: id,
    action: kind === "reverse" ? "payment.reversed" : "payment.allocated",
    metadata: { amountPaise: String(kind === "reverse" ? payment.amountPaise : allocationTotal(operation.allocations)) } });
}

export class PaymentsService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, org: string, filters: ReturnType<typeof directoryInput>, exporting = false) {
    return this.access.within(headers, org, "read", (tx) => paymentDirectory(tx, org, filters, exporting));
  }

  openInvoices(headers: Headers, org: string, customer: string, limit: number, after?: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const { rows } = await tx.execute<{ id: string; number: string; balancePaise: string }>(sql`
        select id,number,balance_paise::text as "balancePaise" from payflow.invoices
        where organization_id=${org} and customer_id=${customer} and status='issued' and balance_paise>0
        ${after ? sql`and id>${after}` : sql``} order by id limit ${limit + 1}`);
      return page(rows, limit);
    });
  }

  dashboard(headers: Headers, org: string) {
    return this.access.within(headers, org, "read", (tx) => paymentDashboard(tx, org), { isolationLevel: "repeatable read" });
  }

  get(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "read", (tx) => paymentDetail(tx, org, id), { isolationLevel: "repeatable read" });
  }

  record(headers: Headers, org: string, input: ReturnType<typeof paymentInput>) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const payment = await recordPayment(tx, org, actorId, input);
      return paymentDetail(tx, org, payment.id);
    });
  }

  change(headers: Headers, org: string, id: string, key: string, operation: PaymentOperation) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await changePayment(tx, org, actorId, id, key, operation);
      return paymentDetail(tx, org, id);
    });
  }

  requestReversal(headers: Headers, org: string, id: string, key: string, reason: string) {
    return this.access.within(headers, org, "write", (tx, actor) =>
      submitApproval(tx, org, actor, { type: "payment_reversal", resourceId: id, reason }, { key }));
  }

  attach(headers: Headers, org: string, id: string, file: ReturnType<typeof invoiceFile>) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await lockPayment(tx, org, id);
      const scope = evidenceScope(org, id);
      const [prior] = await tx.select(evidenceMetadata).from(paymentEvidence).where(and(scope,
        eq(paymentEvidence.sourceHash, file.sourceHash)));
      if (prior) return prior;
      const [limit] = await tx.select({ count: sql<number>`count(*)::int` }).from(paymentEvidence).where(scope);
      if (limit.count >= 10) throw new ConflictException("A payment can hold up to ten evidence files");
      const [item] = await tx.insert(paymentEvidence).values({ ...file, organizationId: org, paymentId: id }).returning(evidenceMetadata);
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "payment.evidence_added", metadata: { evidenceId: item.id } });
      return item;
    });
  }

  download(headers: Headers, org: string, id: string, fileId: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [file] = await tx.select().from(paymentEvidence).where(and(evidenceScope(org, id), eq(paymentEvidence.id, fileId)));
      if (!file) throw new NotFoundException("Payment evidence not found");
      return file;
    });
  }
}
