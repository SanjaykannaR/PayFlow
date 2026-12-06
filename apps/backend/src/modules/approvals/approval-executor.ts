import { ConflictException } from "@nestjs/common";
import { and, eq, sql } from "@payflow/db/queries";
import { bankTransactions, customers, reminderApprovals, reminderDeliveries, reminderDraftHistory, reminderDrafts } from "@payflow/db/schema";
import { approvedPayload } from "../collections/delivery.service.js";
import { lockDraft, requireCurrentDraftBalance, requireReminderEligibility } from "../collections/reminders.service.js";
import { invalidateApprovals } from "../customers/customers.service.js";
import { transitionDispute } from "../disputes/disputes.service.js";
import type { Transaction } from "../identity/tenant-access.js";
import { changePayment, lockReceiptRecording } from "../payments/payments.service.js";
import { recordEvent } from "../receivables/audit.js";
import { reconciliationAction, type ReconciliationService } from "../reconciliation/reconciliation.service.js";
import { captureProposal, isReminder, type Proposal } from "./approval-capture.js";
import type { ApprovalRequest, ApprovalVersion } from "./approval-store.js";

export function versionProposal(request: ApprovalRequest, version: ApprovalVersion): Proposal {
  const { reason, operation, suggestionId } = version.payload;
  return { type: request.type, resourceId: request.resourceId,
    ...(typeof reason === "string" ? { reason } : {}),
    ...(operation === "confirm" || operation === "unmatch" ? { operation } : {}),
    ...(typeof suggestionId === "string" ? { suggestionId } : {}) };
}

export async function executeApproval(tx: Transaction, reconciliation: ReconciliationService, request: ApprovalRequest, version: ApprovalVersion) {
  const org = request.organizationId;
  const actor = request.approvedBy!;
  const { type, resourceId } = request;
  const proposal = versionProposal(request, version);
  if (type === "reconciliation" && proposal.operation === "confirm") {
    await tx.select({ id: bankTransactions.id }).from(bankTransactions)
      .where(and(eq(bankTransactions.organizationId, org), eq(bankTransactions.id, resourceId))).for("update");
    await lockReceiptRecording(tx, org);
  }
  const current = await captureProposal(tx, org, proposal, true);
  if (current.fingerprint !== version.fingerprint) throw new ConflictException("Review a new request because the underlying action changed");

  if (isReminder(type)) {
    const originalRevision = version.payload.revision as number;
    const { draft, invoice, recipient } = await lockDraft(tx, org, resourceId, originalRevision);
    if (!recipient || recipient !== version.payload.recipient) throw new ConflictException("Reminder recipient changed");
    await requireReminderEligibility(tx, org, invoice);
    requireCurrentDraftBalance(draft, invoice.balancePaise);
    const subject = version.payload.subject as string;
    const body = version.payload.body as string;
    let revision = draft.revision;
    if (subject !== draft.subject || body !== draft.body) {
      await tx.insert(reminderDraftHistory).values({ organizationId: org, draftId: draft.id, revision,
        recipient: draft.recipient, subject: draft.subject, body: draft.body });
      revision++;
      await tx.update(reminderDrafts).set({ subject, body, revision }).where(and(eq(reminderDrafts.organizationId, org), eq(reminderDrafts.id, draft.id)));
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: draft.id, action: "collections.draft_revised",
        metadata: { revision: String(revision), approvalRequestId: request.id } });
    }
    const [grant] = await tx.insert(reminderApprovals).values({ organizationId: org, draftId: draft.id, revision,
      recipient, subject, body, actorId: actor }).returning();
    await approvedPayload(tx, org, grant);
    await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: draft.id, action: "collections.draft_approved",
      metadata: { revision: String(revision), approvalId: grant.id, approvalRequestId: request.id } });
    const [delivery] = await tx.insert(reminderDeliveries).values({ organizationId: org, approvalId: grant.id,
      actorId: actor, idempotencyKey: request.id }).returning({ id: reminderDeliveries.id });
    await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: draft.id, action: "collections.delivery_queued",
      metadata: { deliveryId: delivery.id, approvalId: grant.id, approvalRequestId: request.id } });
    return { deliveryId: delivery.id, outcome: "Email queued for delivery" };
  }

  if (type === "payment_reversal") {
    await changePayment(tx, org, actor, resourceId, request.id, { kind: "reverse", reason: proposal.reason! });
    return { deliveryId: null, outcome: "Payment reversed and balances restored" };
  }
  if (type === "reconciliation") {
    const input = proposal.operation === "confirm" ? { kind: "confirm", suggestionId: proposal.suggestionId }
      : { kind: "unmatch", note: proposal.reason };
    await reconciliation.changeInTransaction(tx, org, actor, resourceId, request.id, reconciliationAction(input));
    return { deliveryId: null, outcome: proposal.operation === "confirm" ? "Reconciliation confirmed" : "Bank transaction unmatched" };
  }
  if (type === "dispute_escalation") {
    const dispute = current.evidence.dispute as { status: string };
    if (dispute.status === "open") await transitionDispute(tx, org, actor, resourceId, "in_review", proposal.reason!);
    await recordEvent(tx, { organizationId: org, actorId: actor, resourceId, action: "dispute.escalated",
      metadata: { approvalRequestId: request.id } });
    return { deliveryId: null, outcome: "Dispute escalated for internal review" };
  }
  const [updated] = await tx.update(customers).set({ collectionPreference: "paused", updatedAt: sql`clock_timestamp()` })
    .where(and(eq(customers.organizationId, org), eq(customers.id, resourceId), eq(customers.collectionPreference, "email"),
      sql`${customers.archivedAt} is null`)).returning({ id: customers.id });
  if (!updated) throw new ConflictException("Customer collection preference changed");
  await invalidateApprovals(tx, org, updated.id, actor, "collections_paused");
  await recordEvent(tx, { organizationId: org, actorId: actor, resourceId, action: "customer.collections_paused",
    metadata: { approvalRequestId: request.id } });
  return { deliveryId: null, outcome: "Customer collections paused" };
}
