import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { approvalTypes, bankTransactions, customers, reminderDrafts } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { identifier, object, requiredText } from "../receivables/input.js";
import { suggestionsFor } from "../reconciliation/reconciliation-queries.js";

export type ApprovalType = typeof approvalTypes[number];
export type Proposal = { type: ApprovalType; resourceId: string; reason?: string; suggestionId?: string; operation?: "confirm" | "unmatch" };
export const isReminder = (type: ApprovalType) => type === "reminder" || type === "formal_communication";
export const needsSecondUser = (type: ApprovalType) => ["payment_reversal", "reconciliation", "workflow"].includes(type);

export function proposalInput(raw: unknown): Proposal {
  const { type, resourceId, reason, operation, suggestionId } = object(raw, ["type", "resourceId", "reason", "operation", "suggestionId"]);
  if (!approvalTypes.includes(type as ApprovalType)) throw new BadRequestException("Choose a supported approval type");
  const kind = type as ApprovalType;
  const base = { type: kind, resourceId: identifier(resourceId, "resourceId") };
  if (isReminder(kind)) {
    if (reason !== undefined || operation !== undefined || suggestionId !== undefined) throw new BadRequestException("Use the stored reminder revision");
    return base;
  }
  if (kind === "reconciliation" && operation === "confirm") {
    if (reason !== undefined || typeof suggestionId !== "string" || !/^[a-f0-9]{64}$/.test(suggestionId)) {
      throw new BadRequestException("Choose a current reconciliation suggestion");
    }
    return { ...base, operation, suggestionId };
  }
  if (suggestionId !== undefined || (kind === "reconciliation" ? operation !== "unmatch" : operation !== undefined)) {
    throw new BadRequestException("Choose a supported action");
  }
  return { ...base, ...(kind === "reconciliation" ? { operation: "unmatch" as const } : {}),
    reason: requiredText(reason, "Reason", 500) };
}

type Capture = {
  payload: Record<string, unknown>; evidence: Record<string, unknown>; fingerprint: string;
  customerId: string | null; invoiceId: string | null; agentRunId: string | null; amountPaise: string | null; priority: boolean;
};

export const approvalHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function customerContext(tx: Transaction, org: string, id: string, lock?: "share" | "no key update") {
  const query = tx.select({ id: customers.id, name: customers.name, archived: customers.archivedAt,
    email: customers.email, preference: customers.collectionPreference }).from(customers)
    .where(and(eq(customers.organizationId, org), eq(customers.id, id)));
  const [customer] = lock ? await query.for(lock) : await query;
  if (!customer) throw new NotFoundException("Customer not found");
  if (customer.archived) throw new ConflictException("Customer is archived");
  return customer;
}

async function riskContext(tx: Transaction, org: string, customerId: string) {
  const { rows: [risk] } = await tx.execute(sql`select a.score,a.category,a.version,a.calculated_at as "calculatedAt"
    from payflow.risk_schedules s join payflow.risk_assessments a on a.organization_id=s.organization_id
      and a.customer_id=s.customer_id and a.id=s.latest_assessment_id
    where s.organization_id=${org} and s.customer_id=${customerId}`);
  return risk ?? null;
}

async function invoiceContext(tx: Transaction, org: string, id: string, lock: boolean) {
  const invoice = await findInvoice(tx, org, id, lock);
  return { id: invoice.id, number: invoice.number, customerId: invoice.customerId,
    balancePaise: String(invoice.balancePaise), status: invoice.status, settlement: invoice.paymentSettledAt };
}

async function paymentContext(tx: Transaction, org: string, id: string, lock: boolean, allowLinked = false) {
  const { rows: [payment] } = await tx.execute<{ customerId: string; amountPaise: string; receivedOn: string }>(sql`
    select customer_id as "customerId",amount_paise::text as "amountPaise",received_on::text as "receivedOn"
    from payflow.payments where organization_id=${org} and id=${id} ${lock ? sql`for update` : sql``}`);
  if (!payment) throw new NotFoundException("Payment not found");
  const { rows: [flags] } = await tx.execute<{ reversed: boolean; linked: boolean }>(sql`select
    exists(select 1 from payflow.payment_actions a where a.organization_id=${org} and a.payment_id=${id} and a.kind='reverse') as reversed,
    exists(select 1 from payflow.bank_transactions b where b.organization_id=${org} and b.payment_id=${id}) as linked`);
  if (flags.reversed) throw new ConflictException("Payment has been reversed");
  if (flags.linked && !allowLinked) throw new ConflictException("Unmatch the bank transaction before reversing this payment");
  const { rows } = await tx.execute<{ id: string; amountPaise: string }>(sql`select invoice_id as id,sum(amount_paise)::text as "amountPaise"
    from payflow.payment_allocations where organization_id=${org} and payment_id=${id} group by invoice_id order by invoice_id`);
  const invoices = [];
  for (const row of rows) invoices.push({ ...await invoiceContext(tx, org, row.id, lock), allocatedPaise: row.amountPaise });
  return { ...payment, id, invoices };
}

export async function captureProposal(tx: Transaction, org: string, proposal: Proposal, lock = false): Promise<Capture> {
  const { type, resourceId } = proposal;
  let customerId: string | null = null;
  let invoiceId: string | null = null;
  let amountPaise: string | null = null;
  let agentRunId: string | null = null;
  const payload: Record<string, unknown> = { ...proposal };
  const source: Record<string, unknown> = {};

  if (isReminder(type)) {
    const query = tx.select().from(reminderDrafts).where(and(eq(reminderDrafts.organizationId, org), eq(reminderDrafts.id, resourceId)));
    const [draft] = lock ? await query.for("update") : await query;
    if (!draft) throw new NotFoundException("Reminder draft not found");
    if (type !== (draft.tone === "formal" ? "formal_communication" : "reminder")) throw new BadRequestException("Request type differs from the draft");
    const { rows: [run] } = await tx.execute<{ invoiceId: string; createdAt: Date }>(sql`select invoice_id as "invoiceId",created_at as "createdAt"
      from payflow.collection_runs where organization_id=${org} and id=${draft.runId}`);
    const invoice = await invoiceContext(tx, org, run.invoiceId, lock);
    const { rows: [active] } = await tx.execute(sql`select id from payflow.disputes where organization_id=${org} and invoice_id=${invoice.id}
      and (status in (${activeDisputeStatusSql}) or created_at>=${run.createdAt}) limit 1`);
    const { rows: [approved] } = await tx.execute(sql`select id from payflow.reminder_approvals where organization_id=${org}
      and draft_id=${draft.id} and revision=${draft.revision} limit 1`);
    if (approved || invoice.status !== "issued" || invoice.balancePaise === "0" || active ||
      (invoice.settlement && new Date(run.createdAt) <= invoice.settlement) ||
      (draft.balanceAtDraft !== null && String(draft.balanceAtDraft) !== invoice.balancePaise)) {
      throw new ConflictException("Reminder is ineligible or its balance changed");
    }
    customerId = invoice.customerId;
    invoiceId = invoice.id;
    agentRunId = draft.runId;
    amountPaise = invoice.balancePaise;
    Object.assign(payload, { revision: draft.revision, recipient: draft.recipient, subject: draft.subject, body: draft.body });
    Object.assign(source, { invoice, recipient: draft.recipient, revision: draft.revision,
      message: approvalHash([draft.subject, draft.body]), recommendedOn: draft.recommendedOn });
  } else if (type === "payment_reversal") {
    const payment = await paymentContext(tx, org, resourceId, lock);
    customerId = payment.customerId;
    invoiceId = payment.invoices.length === 1 ? payment.invoices[0].id : null;
    amountPaise = payment.amountPaise;
    source.payment = payment;
  } else if (type === "reconciliation") {
    const query = tx.select().from(bankTransactions).where(and(eq(bankTransactions.organizationId, org), eq(bankTransactions.id, resourceId)));
    const [bank] = lock ? await query.for("update") : await query;
    if (!bank) throw new NotFoundException("Bank transaction not found");
    amountPaise = String(bank.amountPaise);
    source.bank = { id: bank.id, date: bank.postedOn, reference: bank.reference, status: bank.status,
      amountPaise, paymentId: bank.paymentId };
    if (proposal.operation === "unmatch") {
      if (!bank.paymentId || bank.status !== "matched") throw new ConflictException("Bank transaction has no current match");
      const payment = await paymentContext(tx, org, bank.paymentId, lock, true);
      customerId = payment.customerId;
      invoiceId = payment.invoices.length === 1 ? payment.invoices[0].id : null;
      source.payment = payment;
    } else {
      const [ranked] = await suggestionsFor(tx, org, resourceId);
      const suggestion = ranked?.suggestions.find((item) => item.id === proposal.suggestionId);
      if (!suggestion) throw new ConflictException("Reconciliation suggestion changed");
      source.suggestion = suggestion;
      if (suggestion.kind === "link") {
        const payment = await paymentContext(tx, org, suggestion.paymentId, lock);
        customerId = payment.customerId;
        invoiceId = payment.invoices.length === 1 ? payment.invoices[0].id : null;
        source.payment = payment;
      } else {
        const invoices = [];
        for (const item of [...suggestion.allocations].sort((a, b) => a.invoiceId.localeCompare(b.invoiceId))) {
          const invoice = await invoiceContext(tx, org, item.invoiceId, lock);
          if (invoice.status !== "issued" || BigInt(invoice.balancePaise) < BigInt(item.amountPaise)) {
            throw new ConflictException("Reconciliation allocation exceeds the current balance");
          }
          invoices.push({ ...invoice, allocatedPaise: item.amountPaise });
        }
        customerId = invoices[0].customerId;
        invoiceId = invoices.length === 1 ? invoices[0].id : null;
        source.invoices = invoices;
      }
    }
  } else if (type === "dispute_escalation") {
    const { rows: [dispute] } = await tx.execute<{ invoiceId: string; status: string; reason: string; claimed: string | null; version: number }>(sql`
      select invoice_id as "invoiceId",status,reason,amount_paise::text as claimed,version from payflow.disputes where organization_id=${org} and id=${resourceId}
      ${lock ? sql`for update` : sql``}`);
    if (!dispute) throw new NotFoundException("Dispute not found");
    const invoice = await invoiceContext(tx, org, dispute.invoiceId, lock);
    if (!["open","in_review","awaiting_customer","negotiation"].includes(dispute.status) || invoice.status !== "issued" || invoice.balancePaise === "0") {
      throw new ConflictException("Dispute is no longer eligible for escalation");
    }
    invoiceId = invoice.id;
    customerId = invoice.customerId;
    amountPaise = dispute.claimed !== null && BigInt(dispute.claimed) < BigInt(invoice.balancePaise) ? dispute.claimed : invoice.balancePaise;
    Object.assign(source, { invoice, dispute });
  } else {
    customerId = resourceId;
    const { rows } = await tx.execute<{ id: string; balancePaise: string }>(sql`select id,number,balance_paise::text as "balancePaise",status
      from payflow.invoices
      where organization_id=${org} and customer_id=${resourceId} and status='issued' order by id ${lock ? sql`for update` : sql``}`);
    amountPaise = String(rows.reduce((total, row) => total + BigInt(row.balancePaise), 0n));
    source.invoices = rows;
  }

  const customer = customerId ? await customerContext(tx, org, customerId, lock ? (type === "workflow" ? "no key update" : "share") : undefined) : null;
  if (isReminder(type) && (customer?.preference !== "email" || customer.email !== payload.recipient)) {
    throw new ConflictException("Customer communication preference or recipient changed");
  }
  if (type === "workflow" && customer?.preference !== "email") throw new ConflictException("Collections are already paused");
  source.customer = customer;
  const risk = customerId ? await riskContext(tx, org, customerId) : null;
  return { payload, evidence: { ...source, risk }, fingerprint: approvalHash(source), customerId, invoiceId, agentRunId, amountPaise,
    priority: type === "formal_communication" || type === "dispute_escalation" || needsSecondUser(type) || risk?.category === "high" };
}
