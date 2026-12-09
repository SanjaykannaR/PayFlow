import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, asc, eq, gt, sql } from "@payflow/db/queries";
import { collectionRuns, customers, disputes, invoices, reminderApprovals, reminderDeliveries, reminderDraftHistory, reminderDrafts } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";

type Headers = IncomingMessage["headers"];
type Content = { subject: string; body: string };

const scope = (orgId: string, draftId: string) =>
  and(eq(reminderDrafts.organizationId, orgId), eq(reminderDrafts.id, draftId));
const laterDispute = sql`exists(select 1 from payflow.disputes h where h.organization_id=${invoices.organizationId}
  and h.invoice_id=${invoices.id} and h.created_at>=${collectionRuns.createdAt})`;

function approvalScope(
  orgId: string | typeof reminderDrafts.organizationId,
  draftId: string | typeof reminderDrafts.id,
  revision: number | typeof reminderDrafts.revision,
) {
  return and(eq(reminderApprovals.organizationId, orgId), eq(reminderApprovals.draftId, draftId),
    eq(reminderApprovals.revision, revision));
}

export function readDrafts(tx: Transaction) {
  return tx.select({ id: reminderDrafts.id, invoiceId: collectionRuns.invoiceId, runId: reminderDrafts.runId,
    revision: reminderDrafts.revision, recipient: reminderDrafts.recipient, subject: reminderDrafts.subject,
    invoiceNumber: invoices.number, customer: customers.name,
    language: collectionRuns.language, tone: reminderDrafts.tone, recommendedOn: reminderDrafts.recommendedOn,
    requiresApprovalCenter: sql<boolean>`${reminderDrafts.balanceAtDraft} is not null`,
    approvalRequestId: sql<string | null>`(select a.id from payflow.approval_requests a where
      a.organization_id=${reminderDrafts.organizationId} and a.resource_id=${reminderDrafts.id}
      and a.type in ('reminder','formal_communication') order by a.created_at desc limit 1)`,
    approvalRequestedAt: reminderDrafts.approvalRequestedAt,
    body: reminderDrafts.body, approvalId: sql<string | null>`case when ${reminderApprovals.invalidatedAt} is null
      and ${customers.email} = ${reminderDrafts.recipient}
      and (${reminderDrafts.balanceAtDraft} is null or ${reminderDrafts.balanceAtDraft} = ${invoices.balancePaise})
      and (${invoices.paymentSettledAt} is null or ${collectionRuns.createdAt} > ${invoices.paymentSettledAt})
      and not ${laterDispute} then ${reminderApprovals.id} end`,
    deliveryId: reminderDeliveries.id, deliveryStatus: reminderDeliveries.status,
    status: sql<"draft" | "approved" | "needs_revision" | "settled">`case
      when ${collectionRuns.createdAt} <= ${invoices.paymentSettledAt} then 'settled'
      when ${customers.email} is distinct from ${reminderDrafts.recipient}
        or (${reminderDrafts.balanceAtDraft} is not null and ${reminderDrafts.balanceAtDraft} <> ${invoices.balancePaise})
        or ${laterDispute} or ${reminderApprovals.invalidatedAt} is not null then 'needs_revision'
      when ${reminderApprovals.id} is not null then 'approved' else 'draft' end`,
  }).from(reminderDrafts)
    .innerJoin(collectionRuns, and(eq(collectionRuns.organizationId, reminderDrafts.organizationId),
      eq(collectionRuns.id, reminderDrafts.runId)))
    .innerJoin(invoices, and(eq(invoices.organizationId, collectionRuns.organizationId), eq(invoices.id, collectionRuns.invoiceId)))
    .innerJoin(customers, and(eq(customers.organizationId, invoices.organizationId), eq(customers.id, invoices.customerId)))
    .leftJoin(reminderApprovals, and(eq(reminderApprovals.organizationId, reminderDrafts.organizationId),
      eq(reminderApprovals.draftId, reminderDrafts.id), eq(reminderApprovals.revision, reminderDrafts.revision),
      eq(reminderApprovals.recipient, reminderDrafts.recipient), eq(reminderApprovals.subject, reminderDrafts.subject),
      eq(reminderApprovals.body, reminderDrafts.body)))
    .leftJoin(reminderDeliveries, and(eq(reminderDeliveries.organizationId, reminderApprovals.organizationId),
      eq(reminderDeliveries.approvalId, reminderApprovals.id)));
}

async function detail(tx: Transaction, orgId: string, id: string) {
  const [draft] = await readDrafts(tx).where(scope(orgId, id));
  if (!draft) throw new NotFoundException("Reminder draft not found");
  return draft;
}

export async function lockDraft(tx: Transaction, orgId: string, id: string, revision: number) {
  const [draft] = await tx.select().from(reminderDrafts).where(scope(orgId, id)).for("update");
  if (!draft) throw new NotFoundException("Reminder draft not found");
  if (draft.revision !== revision) throw new ConflictException("Reminder revision changed. Reload the draft.");
  const [run] = await tx.select({ invoiceId: collectionRuns.invoiceId, createdAt: collectionRuns.createdAt }).from(collectionRuns).where(and(
    eq(collectionRuns.organizationId, orgId), eq(collectionRuns.id, draft.runId),
  ));
  const invoice = await findInvoice(tx, orgId, run.invoiceId, true);
  if (invoice.paymentSettledAt && run.createdAt <= invoice.paymentSettledAt) {
    throw new ConflictException("This reminder predates invoice settlement. Generate a new draft if a balance is due.");
  }
  const { rows: [disputedSince] } = await tx.execute(sql`select 1 from payflow.disputes h where h.organization_id=${orgId}
    and h.invoice_id=${invoice.id} and h.created_at>=${run.createdAt} limit 1`);
  if (disputedSince) throw new ConflictException("This reminder predates a dispute. Generate a fresh draft after resolution.");
  const [customer] = await tx.select({ email: customers.email }).from(customers)
    .where(and(eq(customers.organizationId, orgId), eq(customers.id, invoice.customerId))).for("share");
  return { draft, invoice, recipient: customer.email };
}

function activeDisputes(
  tx: Transaction, orgId: string, invoiceId: string | typeof invoices.id,
) {
  return tx.select({ id: disputes.id }).from(disputes).where(and(
    eq(disputes.organizationId, orgId), eq(disputes.invoiceId, invoiceId),
    sql`${disputes.status} in (${activeDisputeStatusSql})`,
  ));
}

export async function requireReminderEligibility(tx: Transaction, orgId: string, invoice: Awaited<ReturnType<typeof findInvoice>>) {
  const [activeDispute] = await activeDisputes(tx, orgId, invoice.id).limit(1);
  if (invoice.status !== "issued" || invoice.balancePaise === 0n || activeDispute) {
    throw new ConflictException("This invoice is ineligible for a reminder");
  }
  const [customer] = await tx.select({ archivedAt: customers.archivedAt, preference: customers.collectionPreference })
    .from(customers).where(and(eq(customers.organizationId, orgId), eq(customers.id, invoice.customerId))).for("share");
  if (customer.archivedAt || customer.preference === "paused") {
    throw new ConflictException("Collections are paused for this customer");
  }
}

export function requireCurrentDraftBalance(draft: typeof reminderDrafts.$inferSelect, balance: bigint) {
  if (draft.balanceAtDraft !== null && (!draft.approvalRequestedAt || draft.balanceAtDraft !== balance)) {
    throw new ConflictException("Review a requested revision with the current invoice balance");
  }
}

export function eligibleReminderDrafts(tx: Transaction, orgId: string) {
  const approvals = tx.select({ id: reminderApprovals.id }).from(reminderApprovals)
    .where(approvalScope(reminderDrafts.organizationId, reminderDrafts.id, reminderDrafts.revision));
  return tx.select({ id: reminderDrafts.id, invoiceId: sql<string>`${invoices.id}`.as("invoice_id"),
    number: invoices.number, date: reminderDrafts.createdAt }).from(reminderDrafts)
    .innerJoin(collectionRuns, and(eq(collectionRuns.organizationId, reminderDrafts.organizationId),
      eq(collectionRuns.id, reminderDrafts.runId)))
    .innerJoin(invoices, and(eq(invoices.organizationId, collectionRuns.organizationId), eq(invoices.id, collectionRuns.invoiceId)))
    .innerJoin(customers, and(eq(customers.organizationId, invoices.organizationId), eq(customers.id, invoices.customerId)))
    .where(and(eq(reminderDrafts.organizationId, orgId), eq(customers.email, reminderDrafts.recipient),
      sql`${customers.archivedAt} is null`, eq(customers.collectionPreference, "email"),
      eq(invoices.status, "issued"), gt(invoices.balancePaise, 0n),
      sql`(${reminderDrafts.balanceAtDraft} is null or ${reminderDrafts.balanceAtDraft} = ${invoices.balancePaise})`,
      sql`(${collectionRuns.workflowTone} is null or ${reminderDrafts.approvalRequestedAt} is not null)`,
      sql`(exists (select 1 from payflow.approval_requests a where a.organization_id=${orgId}
        and a.resource_id=${reminderDrafts.id} and a.type in ('reminder','formal_communication')
        and a.status='pending' and a.amount_paise=${invoices.balancePaise}::text and a.expires_at>statement_timestamp())
        or not exists (select 1 from payflow.approval_requests a
          where a.organization_id=${orgId} and a.resource_id=${reminderDrafts.id} and a.type in ('reminder','formal_communication')))`,
      sql`(${invoices.paymentSettledAt} is null or ${collectionRuns.createdAt} > ${invoices.paymentSettledAt})`,
      sql`not ${laterDispute}`,
      sql`not exists (${approvals})`, sql`not exists (${activeDisputes(tx, orgId, invoices.id)})`))
    .as("eligible_drafts");
}

export class RemindersService {
  constructor(private readonly access: TenantAccess) {}

  pendingCount(headers: Headers, orgId: string) {
    return this.access.within(headers, orgId, "owner_read", async (tx) => {
      const [result] = await tx.select({ count: sql<number>`count(*)`.mapWith(Number) }).from(eligibleReminderDrafts(tx, orgId));
      return result;
    });
  }

  list(headers: Headers, orgId: string, limit: number, after?: string, invoiceId?: string) {
    return this.access.within(headers, orgId, "owner_read", async (tx) => {
      const rows = await readDrafts(tx).where(and(eq(reminderDrafts.organizationId, orgId),
        after ? gt(reminderDrafts.id, after) : undefined, invoiceId ? eq(collectionRuns.invoiceId, invoiceId) : undefined))
        .orderBy(asc(reminderDrafts.id)).limit(limit + 1);
      return page(rows, limit);
    });
  }

  get(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "owner_read", (tx) => detail(tx, orgId, id));
  }

  edit(headers: Headers, orgId: string, id: string, revision: number, content: Content) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const { draft, invoice, recipient } = await lockDraft(tx, orgId, id, revision);
      const [run] = await tx.select({ workflowTone: collectionRuns.workflowTone }).from(collectionRuns)
        .where(and(eq(collectionRuns.organizationId, orgId), eq(collectionRuns.id, draft.runId)));
      if (run.workflowTone) throw new ConflictException("Review workflow reminder edits in the Approval Center");
      if (!recipient) throw new ConflictException("Add a billing email before updating this draft");
      const [approval] = await tx.select().from(reminderApprovals).where(approvalScope(orgId, id, revision));
      const [delivery] = approval ? await tx.select({ status: reminderDeliveries.status }).from(reminderDeliveries)
        .where(and(eq(reminderDeliveries.organizationId, orgId), eq(reminderDeliveries.approvalId, approval.id))) : [];
      if (delivery && ["queued", "sending", "sent", "uncertain"].includes(delivery.status)) {
        throw new ConflictException("This revision already has an active, sent, or uncertain delivery");
      }
      if (draft.balanceAtDraft !== null && draft.balanceAtDraft !== invoice.balancePaise && content.body === draft.body) {
        throw new ConflictException("Update the reminder message to reflect the current invoice balance");
      }
      if (recipient === draft.recipient && content.subject === draft.subject && content.body === draft.body &&
        !approval?.invalidatedAt) return detail(tx, orgId, id);
      await tx.insert(reminderDraftHistory).values({ organizationId: orgId, draftId: id, revision,
        recipient: draft.recipient, subject: draft.subject, body: draft.body });
      await tx.update(reminderDrafts).set({ ...content, recipient, revision: revision + 1,
        ...(draft.balanceAtDraft === null ? {} : { balanceAtDraft: invoice.balancePaise, approvalRequestedAt: sql`clock_timestamp()` }),
      }).where(scope(orgId, id));
      if (approval && !approval.invalidatedAt) await tx.update(reminderApprovals).set({ invalidatedAt: sql`now()` })
        .where(approvalScope(orgId, id, revision));
      await recordEvent(tx, { organizationId: orgId, actorId, resourceId: id, action: "collections.draft_revised",
        metadata: { revision: String(revision + 1), ...(approval ? { priorApprovalId: approval.id } : {}) } });
      return detail(tx, orgId, id);
    });
  }

  approve(headers: Headers, orgId: string, id: string, revision: number) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const { draft, invoice, recipient } = await lockDraft(tx, orgId, id, revision);
      const { rows: [center] } = await tx.execute(sql`select id from payflow.approval_requests where organization_id=${orgId}
        and resource_id=${id} and type in ('reminder','formal_communication') limit 1`);
      if (draft.balanceAtDraft !== null || center) throw new ConflictException("Review this reminder in the Approval Center");
      if (!recipient || recipient !== draft.recipient) {
        throw new ConflictException("Billing email changed. Save a new revision before approval.");
      }
      await requireReminderEligibility(tx, orgId, invoice);
      requireCurrentDraftBalance(draft, invoice.balancePaise);
      const [prior] = await tx.select().from(reminderApprovals).where(approvalScope(orgId, id, revision));
      if (prior) {
        if (prior.invalidatedAt || prior.recipient !== recipient || prior.subject !== draft.subject || prior.body !== draft.body) {
          throw new ConflictException("Save a new revision before approval.");
        }
        return { approvalId: prior.id, revision };
      }
      const [approval] = await tx.insert(reminderApprovals).values({ organizationId: orgId, draftId: id, revision,
        recipient, subject: draft.subject, body: draft.body, actorId }).returning({ id: reminderApprovals.id });
      await recordEvent(tx, { organizationId: orgId, actorId, resourceId: id, action: "collections.draft_approved",
        metadata: { revision: String(revision), approvalId: approval.id } });
      return { approvalId: approval.id, revision };
    });
  }
}
