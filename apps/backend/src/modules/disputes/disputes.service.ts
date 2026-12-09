import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, asc, eq, gt, sql } from "@payflow/db/queries";
import { activeDisputeStatuses, customers, disputeActivity, disputeEvidence, disputeHistory, disputeResolutions, disputes, invoiceDocuments } from "@payflow/db/schema";
import { managerAccess, team } from "../action-center/action-queries.js";
import { TenantAccess, requireMembership, type Transaction } from "../identity/tenant-access.js";
import { invoiceFile } from "../invoices/invoice-records.js";
import { documentMetadata, findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import type { activityInput, assignmentInput, dashboardInput, draftInput, evidenceInput, openInput, transitionInput } from "./dispute-input.js";
import { activityScope, activityTimeline, caseContext, caseScope, dashboard, evidenceFields,
  findCase, requireCaseOperator, requireCaseVersion, serializeCase, type Dispute } from "./dispute-queries.js";

type Headers = IncomingMessage["headers"];
type Status = Dispute["status"];
export const isActiveDispute = (status: Status) => activeDisputeStatuses.some((value) => value === status);
const transitions: Record<Status, readonly Status[]> = {
  open: ["in_review", "escalated", "rejected"],
  in_review: ["awaiting_customer", "negotiation", "escalated", "resolved", "rejected"],
  awaiting_customer: ["in_review", "negotiation", "escalated", "resolved", "rejected"],
  negotiation: ["in_review", "awaiting_customer", "escalated", "resolved", "rejected"],
  escalated: ["in_review", "awaiting_customer", "negotiation", "resolved", "rejected"],
  resolved: ["closed"], closed: [], rejected: [],
};

export function canTransition(from: Status, to: Status) { return transitions[from].includes(to); }

async function historyFor(tx: Transaction, dispute: Dispute) {
  return tx.select().from(disputeHistory)
    .where(and(eq(disputeHistory.organizationId, dispute.organizationId), eq(disputeHistory.disputeId, dispute.id)))
    .orderBy(asc(disputeHistory.sequence));
}
const basicDetail = async (tx: Transaction, row: Dispute) => ({ ...serializeCase(row), history: await historyFor(tx, row) });
const consistent = { isolationLevel: "repeatable read" as const };

export class DisputesService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, org: string, limit: number, after?: string, invoiceId?: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const rows = await tx.select().from(disputes).where(and(eq(disputes.organizationId, org),
        after ? gt(disputes.id, after) : undefined, invoiceId ? eq(disputes.invoiceId, invoiceId) : undefined))
        .orderBy(asc(disputes.id)).limit(limit + 1);
      return page(rows.map(serializeCase), limit);
    });
  }

  dashboard(headers: Headers, org: string, filters: ReturnType<typeof dashboardInput>) {
    return this.access.within(headers, org, "read", (tx) => dashboard(tx, org, filters), consistent);
  }

  get(headers: Headers, org: string, id: string, limit = 30, after?: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      const row = await findCase(tx, org, id);
      const context = await caseContext(tx, org, id);
      const canManage = await managerAccess(tx, org, actor);
      const [resolution] = await tx.select().from(disputeResolutions)
        .where(and(eq(disputeResolutions.organizationId, org), eq(disputeResolutions.disputeId, id)));
      const evidence = await tx.select(evidenceFields).from(disputeEvidence)
        .where(and(eq(disputeEvidence.organizationId, org), eq(disputeEvidence.disputeId, id))).orderBy(asc(disputeEvidence.createdAt));
      const linkedDocuments = await tx.select(documentMetadata).from(invoiceDocuments)
        .where(and(eq(invoiceDocuments.organizationId, org), eq(invoiceDocuments.invoiceId, row.invoiceId)));
      const { rows: paymentDocuments } = await tx.execute(sql`select distinct e.id,e.payment_id as "paymentId",e.name,e.media_type as "mediaType"
        from payflow.payment_evidence e join payflow.payment_allocations p on p.organization_id=e.organization_id and p.payment_id=e.payment_id
        where e.organization_id=${org} and p.invoice_id=${row.invoiceId} limit 40`);
      const { archived: _archived, collectionsPaused: _paused, ...invoice } = context;
      return { ...await basicDetail(tx, row), invoice, evidence, linkedDocuments, paymentDocuments,
        activity: await activityTimeline(tx, row, context, limit, after),
        resolution: resolution ? { ...resolution, agreedPaise: resolution.agreedPaise?.toString() ?? null } : null,
        allowedStatuses: transitions[row.status], canManage, canOperate: canManage || row.assignee === actor,
        members: canManage ? await team(tx, org) : [] };
    }, consistent);
  }

  open(headers: Headers, org: string, input: ReturnType<typeof openInput>) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      // Check an existing case before taking the invoice lock. Case decisions may already hold that case row.
      const [existing] = await tx.select({ id: disputes.id }).from(disputes).where(and(eq(disputes.organizationId, org),
        eq(disputes.invoiceId, input.invoiceId), sql`${disputes.status} in (${activeDisputeStatusSql})`)).limit(1);
      if (existing) throw new ConflictException("The invoice already has an active dispute");
      const invoice = await findInvoice(tx, org, input.invoiceId, true);
      if (invoice.status !== "issued" || invoice.balancePaise <= 0n) throw new ConflictException("Only issued invoices with a balance can be disputed");
      if (input.amountPaise !== null && input.amountPaise > invoice.balancePaise) {
        throw new ConflictException("Disputed amount cannot exceed the current invoice balance");
      }
      if (input.assignee) await requireMembership(tx, org, input.assignee, "read");
      const [row] = await tx.insert(disputes).values({ organizationId: org, ...input, amountPaise: input.amountPaise ?? invoice.balancePaise,
        createdAt: sql`clock_timestamp()` })
        .onConflictDoNothing().returning();
      if (!row) throw new ConflictException("The invoice already has an active dispute");
      await tx.insert(disputeHistory).values({ organizationId: org, disputeId: row.id, actorId: actor, sequence: 1,
        toStatus: "open", createdAt: row.createdAt });
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.opened", resourceId: row.id,
        metadata: { invoiceId: input.invoiceId, status: "open", amountPaise: String(input.amountPaise ?? invoice.balancePaise) } });
      return basicDetail(tx, row);
    });
  }

  assign(headers: Headers, org: string, id: string, input: ReturnType<typeof assignmentInput>) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const row = await findCase(tx, org, id, true);
      requireCaseVersion(row, input.version);
      if (!isActiveDispute(row.status)) throw new ConflictException("Only active cases can be reassigned");
      if (input.assignee) await requireMembership(tx, org, input.assignee, "read");
      const [changed] = await tx.update(disputes).set({ assignee: input.assignee, priority: input.priority,
        version: row.version + 1, updatedAt: sql`clock_timestamp()` }).where(caseScope(org, id)).returning();
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.assignment_changed", resourceId: id,
        metadata: { assignee: input.assignee ?? "", priority: input.priority, version: String(changed.version) } });
      return serializeCase(changed);
    });
  }

  transition(headers: Headers, org: string, id: string, input: ReturnType<typeof transitionInput>) {
    return this.access.within(headers, org, "write", (tx, actor) =>
      transitionDispute(tx, org, actor, id, input.status, input.note, input.version, input.resolution));
  }

  activity(headers: Headers, org: string, id: string, input: ReturnType<typeof activityInput>) {
    return this.access.within(headers, org, "member_write", async (tx, actor) => {
      const row = await findCase(tx, org, id, true);
      await requireCaseOperator(tx, row, actor);
      const [saved] = await tx.insert(disputeActivity).values({ organizationId: org, disputeId: id, actorId: actor, ...input })
        .returning({ id: disputeActivity.id });
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.activity_logged", resourceId: id,
        metadata: { activityId: saved.id, kind: input.kind } });
      return saved;
    });
  }

  attach(headers: Headers, org: string, id: string, input: ReturnType<typeof evidenceInput>, raw: Parameters<typeof invoiceFile>[0]) {
    return this.access.within(headers, org, "member_write", async (tx, actor) => {
      const row = await findCase(tx, org, id, true);
      await requireCaseOperator(tx, row, actor);
      const file = invoiceFile(raw);
      const scope = and(eq(disputeEvidence.organizationId, org), eq(disputeEvidence.disputeId, id));
      const [existing] = await tx.select(evidenceFields).from(disputeEvidence)
        .where(and(scope, eq(disputeEvidence.kind, input.kind), eq(disputeEvidence.sourceHash, file.sourceHash)));
      if (existing) return existing;
      const [limit] = await tx.select({ count: sql<number>`count(*)::int` }).from(disputeEvidence).where(scope);
      if (limit.count >= 25) throw new ConflictException("A dispute can hold up to 25 uploaded documents");
      const [saved] = await tx.insert(disputeEvidence).values({ organizationId: org, disputeId: id, actorId: actor, ...file, ...input })
        .returning(evidenceFields);
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.evidence_attached", resourceId: id,
        metadata: { documentId: saved.id, kind: input.kind } });
      return saved;
    });
  }

  download(headers: Headers, org: string, id: string, document: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [file] = await tx.select({ name: disputeEvidence.name, mediaType: disputeEvidence.mediaType, content: disputeEvidence.content })
        .from(disputeEvidence).where(and(eq(disputeEvidence.organizationId, org), eq(disputeEvidence.disputeId, id), eq(disputeEvidence.id, document)));
      if (!file) throw new NotFoundException("Evidence document not found");
      return file;
    });
  }

  draft(headers: Headers, org: string, id: string, input: ReturnType<typeof draftInput>) {
    return this.access.within(headers, org, "member_write", async (tx, actor) => {
      const row = await findCase(tx, org, id, true);
      await requireCaseOperator(tx, row, actor);
      const invoice = await findInvoice(tx, org, row.invoiceId, true);
      const [customer] = await tx.select().from(customers)
        .where(and(eq(customers.organizationId, org), eq(customers.id, invoice.customerId))).for("share");
      if (!isActiveDispute(row.status) || !customer?.email || customer.archivedAt || customer.collectionPreference !== "email" ||
        invoice.status !== "issued" || invoice.balancePaise === 0n) throw new ConflictException("An active case with an eligible billing address is required");
      const [saved] = await tx.insert(disputeActivity).values({ organizationId: org, disputeId: id, actorId: actor, kind: "draft",
        channel: "email", ...input, recipient: customer.email, balancePaise: invoice.balancePaise, caseVersion: row.version })
        .returning({ id: disputeActivity.id });
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.draft_saved", resourceId: id, metadata: { draftId: saved.id } });
      return saved;
    });
  }

  approve(headers: Headers, org: string, id: string, draftId: string, version: number) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const row = await findCase(tx, org, id, true);
      requireCaseVersion(row, version);
      const [draft] = await tx.select().from(disputeActivity).where(activityScope(org, id, draftId)).for("update");
      if (!draft || draft.kind !== "draft") throw new NotFoundException("Case correspondence draft not found");
      const invoice = await findInvoice(tx, org, row.invoiceId, true);
      const [customer] = await tx.select().from(customers)
        .where(and(eq(customers.organizationId, org), eq(customers.id, invoice.customerId))).for("share");
      if (!isActiveDispute(row.status) || draft.caseVersion !== version || draft.balancePaise !== invoice.balancePaise ||
        !customer || draft.recipient !== customer.email || customer.archivedAt || customer.collectionPreference !== "email") {
        throw new ConflictException("The case or billing details changed. Prepare a current draft.");
      }
      if (!draft.approvedAt) {
        await tx.update(disputeActivity).set({ approvedAt: sql`clock_timestamp()`, approvedBy: actor }).where(activityScope(org, id, draftId));
        await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.correspondence_approved", resourceId: id,
          metadata: { draftId, version: String(version), strategy: draft.strategy! } });
      }
      return { id: draftId, approved: true };
    });
  }
}

export async function transitionDispute(tx: Transaction, org: string, actor: string, id: string, status: Status, note: string,
  version?: number, resolution?: ReturnType<typeof transitionInput>["resolution"]) {
  const row = await findCase(tx, org, id, true);
  requireCaseVersion(row, version);
  if (!canTransition(row.status, status)) throw new ConflictException("Dispute transition is not allowed");
  const now = new Date();
  if (status === "resolved") {
    const invoice = await findInvoice(tx, org, row.invoiceId, true);
    const terms = resolution ?? { outcome: "other" as const, agreedPaise: null, dueOn: null };
    if (terms.agreedPaise !== null && (terms.agreedPaise > invoice.balancePaise ||
      (row.amountPaise !== null && terms.agreedPaise > row.amountPaise))) {
      throw new ConflictException("Agreement cannot exceed disputed outstanding principal");
    }
    await tx.insert(disputeResolutions).values({ organizationId: org, disputeId: id, actorId: actor, note, ...terms, createdAt: now });
  }
  const [updated] = await tx.update(disputes).set({ status, version: row.version + 1, updatedAt: now,
    ...(status === "resolved" ? { resolvedAt: now } : {}) }).where(caseScope(org, id)).returning();
  const [last] = await tx.select({ sequence: sql<number>`coalesce(max(${disputeHistory.sequence}),0)::int` }).from(disputeHistory)
    .where(and(eq(disputeHistory.organizationId, org), eq(disputeHistory.disputeId, id)));
  await tx.insert(disputeHistory).values({ organizationId: org, disputeId: id, actorId: actor, sequence: last.sequence + 1,
    fromStatus: row.status, toStatus: status, note, createdAt: now });
  await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.transitioned", resourceId: id,
    metadata: { invoiceId: row.invoiceId, fromStatus: row.status, toStatus: status,
      ...(status === "resolved" ? { outcome: resolution?.outcome ?? "other" } : {}) } });
  return basicDetail(tx, updated);
}
