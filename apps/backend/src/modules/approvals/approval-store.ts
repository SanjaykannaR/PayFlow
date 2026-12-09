import { ConflictException, NotFoundException } from "@nestjs/common";
import { and, eq, sql } from "@payflow/db/queries";
import { approvalEvents, approvalRequests, approvalVersions } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { approvalHash, captureProposal, isReminder, type Proposal } from "./approval-capture.js";

export type ApprovalRequest = typeof approvalRequests.$inferSelect;
export type ApprovalVersion = typeof approvalVersions.$inferSelect;
export const requestScope = (org: string, id: string) => and(eq(approvalRequests.organizationId, org), eq(approvalRequests.id, id));

export async function approvalEvent(tx: Transaction, request: ApprovalRequest, actor: string, action: string,
  note?: string, key?: string, hash?: string) {
  await tx.insert(approvalEvents).values({ organizationId: request.organizationId, requestId: request.id, version: request.version,
    actorId: actor, action, note, actionKey: key, actionHash: hash });
  await recordEvent(tx, { organizationId: request.organizationId, actorId: actor, resourceId: request.id,
    action: "approval." + action, metadata: { version: String(request.version), type: request.type, resourceId: request.resourceId } });
}

export async function approvalVersion(tx: Transaction, request: ApprovalRequest) {
  const [version] = await tx.select().from(approvalVersions).where(and(eq(approvalVersions.organizationId, request.organizationId),
    eq(approvalVersions.requestId, request.id), eq(approvalVersions.version, request.version)));
  if (!version) throw new NotFoundException("Approval version not found");
  return version;
}

export async function submitApproval(tx: Transaction, org: string, actor: string, proposal: Proposal, options:
  { key?: string; sourceKey?: string; agentRunId?: string; workflow?: boolean } = {}) {
  const { key } = options;
  if (isReminder(proposal.type) && !options.workflow) {
    const { rows: [managed] } = await tx.execute(sql`select 1 from payflow.reminder_drafts d
      join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
      where d.organization_id=${org} and d.id=${proposal.resourceId} and r.workflow_tone is not null`);
    if (managed) throw new ConflictException("This reminder is managed by its workflow approval step");
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"approval-submit:" + org + ":" + (key ?? proposal.resourceId)},0))`);
  if (key) {
    const [prior] = await tx.select().from(approvalRequests).where(and(eq(approvalRequests.organizationId, org), eq(approvalRequests.creationKey, key)));
    if (prior) {
      const [origin] = await tx.select({ payload: approvalVersions.payload }).from(approvalVersions)
        .where(and(eq(approvalVersions.organizationId, org), eq(approvalVersions.requestId, prior.id), eq(approvalVersions.version, 1)));
      const original = Object.fromEntries(Object.keys(proposal).map((field) => [field, origin.payload[field]]));
      if (prior.createdBy !== actor || approvalHash(original) !== approvalHash(proposal)) throw new ConflictException("Idempotency key payload differs");
      return { approvalRequestId: prior.id, status: prior.status };
    }
  }

  let sourceKey = options.sourceKey;
  if (isReminder(proposal.type) && !sourceKey) {
    const { rows: [draft] } = await tx.execute<{ revision: number }>(sql`select revision from payflow.reminder_drafts
      where organization_id=${org} and id=${proposal.resourceId}`);
    if (!draft) throw new NotFoundException("Reminder draft not found");
    sourceKey = "reminder:" + proposal.resourceId + ":" + draft.revision;
  }
  if (sourceKey) {
    const [prior] = await tx.select().from(approvalRequests).where(and(eq(approvalRequests.organizationId, org),
      eq(approvalRequests.sourceKey, sourceKey)));
    if (prior) return { approvalRequestId: prior.id, status: prior.status };
  }

  const captured = await captureProposal(tx, org, proposal);
  const [request] = await tx.insert(approvalRequests).values({ organizationId: org, type: proposal.type, resourceId: proposal.resourceId,
    sourceKey, creationKey: key, createdBy: actor, expiresAt: sql`clock_timestamp()+interval '72 hours'`,
    agentRunId: options.agentRunId ?? captured.agentRunId, priority: captured.priority, amountPaise: captured.amountPaise,
    invoiceId: captured.invoiceId, customerId: captured.customerId }).onConflictDoNothing().returning();
  if (!request) throw new ConflictException("This action already has a live approval request");
  await tx.insert(approvalVersions).values({ organizationId: org, requestId: request.id, version: 1, actorId: actor,
    payload: captured.payload, evidence: captured.evidence, fingerprint: captured.fingerprint });
  await approvalEvent(tx, request, actor, "requested");
  return { approvalRequestId: request.id, status: request.status };
}
