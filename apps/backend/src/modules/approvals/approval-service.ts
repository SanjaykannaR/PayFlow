import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Logger, NotFoundException,
  type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { activeDisputeStatusSql, and, drizzle, eq, sql } from "@payflow/db/queries";
import { approvalEvents, approvalRequests, approvalVersions, reminderDeliveries, reminderDrafts } from "@payflow/db/schema";
import { reminderContent } from "../collections/reminder-input.js";
import { TenantAccess, requireMembership, type Identity, type Transaction } from "../identity/tenant-access.js";
import { identifier, object, page, requiredText } from "../receivables/input.js";
import { ReconciliationService } from "../reconciliation/reconciliation.service.js";
import { approvalHash, captureProposal, isReminder, needsSecondUser, type ApprovalType, type Proposal } from "./approval-capture.js";
import { executeApproval, versionProposal } from "./approval-executor.js";
import { approvalEvent, approvalVersion, requestScope, submitApproval, type ApprovalRequest } from "./approval-store.js";

type Headers = IncomingMessage["headers"];
type Status = ApprovalRequest["status"];
export const reminderInvalid = sql`(a.type in ('reminder','formal_communication') and not exists (
  select 1 from payflow.invoices i join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
  join payflow.reminder_drafts d on d.organization_id=i.organization_id and d.id=a.resource_id
  join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id and r.invoice_id=i.id
  where i.organization_id=a.organization_id and i.id=a.invoice_id and i.status='issued' and i.balance_paise>0
    and i.balance_paise::text=a.amount_paise and (i.payment_settled_at is null or i.payment_settled_at<r.created_at)
    and not exists(select 1 from payflow.disputes h where h.organization_id=i.organization_id and h.invoice_id=i.id and h.created_at>=r.created_at)
    and c.archived_at is null and c.collection_preference='email' and c.email=d.recipient
    and not exists(select 1 from payflow.disputes x where x.organization_id=i.organization_id and x.invoice_id=i.id
      and x.status in (${activeDisputeStatusSql}))
))`;
const effectiveStatus = sql`case when a.status in ('pending','changes_requested','approved') and a.expires_at<=statement_timestamp()
  then 'expired' when a.status in ('pending','changes_requested') and ${reminderInvalid} then 'cancelled' else a.status end`;

export function decisionInput(raw: unknown) {
  const { kind, version, reason, assignee, subject, body } = object(raw, ["kind", "version", "reason", "assignee", "subject", "body"]);
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) throw new BadRequestException("Choose a valid approval version");
  const note = reason === undefined ? undefined : requiredText(reason, "Reason", 500);
  switch (kind) {
    case "approve": case "cancel": case "expire":
      object(raw, ["kind", "version", "reason"]);
      return { kind, version, note } as const;
    case "reject": case "request_changes":
      object(raw, ["kind", "version", "reason"]);
      return { kind, version, note: requiredText(reason, "Reason", 500) } as const;
    case "reassign":
      object(raw, ["kind", "version", "reason", "assignee"]);
      return { kind, version, note: reason === undefined ? undefined : requiredText(reason, "Reason", 300),
        assignee: requiredText(assignee, "Approver", 160) } as const;
    case "edit_approve":
      object(raw, ["kind", "version", "reason", "subject", "body"]);
      return { kind, version, note, content: reminderContent({ subject, body }) } as const;
    case "resubmit":
      object(raw, ["kind", "version", "reason", "subject", "body"]);
      return { kind, version, note, content: subject !== undefined || body !== undefined ? reminderContent({ subject, body }) : undefined } as const;
    default: throw new BadRequestException("Choose a valid approval decision");
  }
}

const roleGate = sql`(m.role ~ '(^|,)(owner|admin|finance_manager)(,|$)' and not m.suspended)`;

// Include actionable pre-center drafts so the sidebar and dashboard reflect the same queue.
async function legacyDrafts(tx: Transaction, org: string) {
  const { rows } = await tx.execute<{ id: string; number: string; customer: string; invoiceId: string; type: "reminder" | "formal_communication" }>(sql`
    select d.id,i.number,c.name as customer,i.id as "invoiceId",
      case when d.tone='formal' then 'formal_communication' else 'reminder' end as type
    from payflow.reminder_drafts d join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
    join payflow.invoices i on i.organization_id=r.organization_id and i.id=r.invoice_id
    join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
    where d.organization_id=${org} and r.workflow_tone is null and (d.balance_at_draft is null or d.balance_at_draft=i.balance_paise)
      and i.status='issued' and i.balance_paise>0
      and (i.payment_settled_at is null or i.payment_settled_at<r.created_at)
      and not exists(select 1 from payflow.disputes h where h.organization_id=i.organization_id and h.invoice_id=i.id and h.created_at>=r.created_at)
      and c.archived_at is null and c.collection_preference='email' and c.email=d.recipient
      and not exists(select 1 from payflow.disputes x where x.organization_id=i.organization_id and x.invoice_id=i.id
        and x.status in (${activeDisputeStatusSql}))
      and not exists(select 1 from payflow.reminder_approvals p where p.organization_id=d.organization_id and p.draft_id=d.id and p.revision=d.revision)
      and not exists(select 1 from payflow.approval_requests a where a.organization_id=d.organization_id and a.resource_id=d.id
        and a.type in ('reminder','formal_communication'))
    order by d.created_at desc,d.id
  `);
  return rows;
}

export class ApprovalService implements OnModuleInit, OnModuleDestroy {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  private readonly reconciliation: ReconciliationService;
  private readonly logger = new Logger(ApprovalService.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(identity: Identity) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
    this.reconciliation = new ReconciliationService(this.access);
  }

  onModuleInit() {
    if (process.env.PAYFLOW_APPROVAL_WORKER === "0") return;
    const tick = () => {
      if (this.active) return;
      this.active = this.runDue().catch(() => this.logger.warn("Approval execution will retry after an infrastructure error."))
        .finally(() => { this.active = undefined; });
    };
    this.timer = setInterval(tick, 3000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.active;
  }

  create(headers: Headers, org: string, key: string, input: Proposal) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const request = await submitApproval(tx, org, actor, input, { key });
      if (isReminder(input.type)) await tx.update(reminderDrafts).set({ approvalRequestedAt: sql`clock_timestamp()` })
        .where(and(eq(reminderDrafts.organizationId, org), eq(reminderDrafts.id, input.resourceId),
          sql`${reminderDrafts.approvalRequestedAt} is null`));
      return request;
    });
  }

  approvers(headers: Headers, org: string) {
    return this.access.within(headers, org, "owner_read", async (tx) => (await tx.execute(sql`select u.id,u.name
      from payflow.member m join payflow."user" u on u.id=m."userId" where m."organizationId"=${org} and ${roleGate}
      order by u.name,u.id`)).rows);
  }

  pending(headers: Headers, org: string) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      const { rows: [value] } = await tx.execute<{ count: number }>(sql`select count(*)::int as count from payflow.approval_requests a
        where a.organization_id=${org} and a.status='pending' and a.expires_at>statement_timestamp() and not ${reminderInvalid}`);
      return { count: value.count + (await legacyDrafts(tx, org)).length };
    }, { isolationLevel: "repeatable read" });
  }

  list(headers: Headers, org: string, limit: number, after?: string, status?: Status, type?: ApprovalType) {
    return this.access.within(headers, org, "owner_read", async (tx) => {
      const { rows: [counts] } = await tx.execute<{
        pending: number; highPriority: number; approved: number; rejected: number; expired: number; failed: number;
      }>(sql`select count(*) filter (where state='pending')::int as pending,
        count(*) filter (where state='pending' and priority)::int as "highPriority",
        count(*) filter (where approved_by is not null)::int as approved,
        count(*) filter (where state='rejected')::int as rejected,
        count(*) filter (where state='expired')::int as expired,
        count(*) filter (where state='failed')::int as failed
        from (select ${effectiveStatus} as state,a.priority,a.approved_by from payflow.approval_requests a where a.organization_id=${org}) d`);
      const { rows } = await tx.execute<{ id: string }>(sql`select a.id,a.type,${effectiveStatus} as status,a.priority,
        a.created_at as "createdAt",a.amount_paise as "amountPaise",c.name as customer,i.number as invoice,u.name as assignee
        from payflow.approval_requests a left join payflow.customers c on c.organization_id=a.organization_id and c.id=a.customer_id
        left join payflow.invoices i on i.organization_id=a.organization_id and i.id=a.invoice_id
        left join payflow."user" u on u.id=a.assigned_to
        where a.organization_id=${org} ${status ? sql`and (${effectiveStatus})=${status}` : sql``}
          ${type ? sql`and a.type=${type}` : sql``} ${after ? sql`and a.id>${after}` : sql``}
        order by a.id limit ${limit + 1}`);
      const legacy = await legacyDrafts(tx, org);
      return { dashboard: { ...counts, pending: counts.pending + legacy.length }, ...page(rows, limit),
        legacy: !after && (!status || status === "pending") ? legacy.filter((row) => !type || type === row.type).slice(0, 25) : [] };
    }, { isolationLevel: "repeatable read" });
  }

  get(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "owner_read", async (tx, viewer) => {
      const [request] = await tx.select().from(approvalRequests).where(requestScope(org, id));
      if (!request) throw new NotFoundException("Approval request not found");
      const version = await approvalVersion(tx, request);
      const { rows: history } = await tx.execute(sql`select e.id,e.version,e.actor_id as "actorId",u.name as actor,
        e.action,e.note,e.created_at as "createdAt" from payflow.approval_events e
        left join payflow."user" u on u.id=e.actor_id
        where e.organization_id=${org} and e.request_id=${id} order by e.created_at,e.id`);
      const { rows: versions } = await tx.execute(sql`select version,actor_id as "actorId",created_at as "createdAt",payload
        from payflow.approval_versions where organization_id=${org} and request_id=${id} order by version desc`);
      const { rows: [actors] } = await tx.execute(sql`select
        (select name from payflow."user" where id=${request.createdBy}) as requester,
        (select name from payflow."user" where id=${request.assignedTo}::text) as assignee,
        (select name from payflow."user" where id=${request.approvedBy}::text) as approver`);
      const [delivery] = request.deliveryId ? await tx.select({ status: reminderDeliveries.status }).from(reminderDeliveries)
        .where(and(eq(reminderDeliveries.organizationId, org), eq(reminderDeliveries.id, request.deliveryId))) : [];
      const { rows: [{ status }] } = await tx.execute<{ status: Status }>(sql`select ${effectiveStatus} as status
        from payflow.approval_requests a where a.organization_id=${org} and a.id=${id}`);
      const { creationKey: _, sourceKey: _source, ...shown } = request;
      return { ...shown, status, payload: version.payload, evidence: version.evidence, history, versions, ...actors,
        deliveryStatus: delivery?.status ?? null, viewer, sensitive: needsSecondUser(request.type) };
    }, { isolationLevel: "repeatable read" });
  }

  decide(headers: Headers, org: string, id: string, key: string, input: ReturnType<typeof decisionInput>) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"approval-decision:" + org + ":" + key},0))`);
      const [request] = await tx.select().from(approvalRequests).where(requestScope(org, id)).for("update");
      if (!request) throw new NotFoundException("Approval request not found");
      const hash = approvalHash([id, input]);
      const [prior] = await tx.select().from(approvalEvents).where(and(eq(approvalEvents.organizationId, org), eq(approvalEvents.actionKey, key)));
      if (prior) {
        if (prior.actionHash !== hash || prior.actorId !== actor) throw new ConflictException("Idempotency key payload differs");
        return { id, status: request.status, version: request.version };
      }
      if (request.version !== input.version || request.expiresAt.getTime() <= Date.now()) throw new ConflictException("Approval version changed or expired");
      if (request.status === "pending" || request.status === "changes_requested") {
        const { rows: [ineligible] } = await tx.execute(sql`select 1 from payflow.approval_requests a
          where a.organization_id=${org} and a.id=${id} and ${reminderInvalid}`);
        if (ineligible) throw new ConflictException("The invoice or reminder is no longer eligible");
      }
      const { kind } = input;
      const withdraw = kind === "cancel" || kind === "expire";
      if (request.status !== "pending" && request.status !== "changes_requested" && !(withdraw && request.status === "approved")) {
        throw new ConflictException("Request can no longer be changed");
      }
      const decision = kind === "approve" || kind === "edit_approve" || kind === "reject" || kind === "request_changes";
      if (decision && request.assignedTo && request.assignedTo !== actor) throw new ForbiddenException("This request belongs to another approver");
      const approving = kind === "approve" || kind === "edit_approve";
      if (approving && needsSecondUser(request.type) && request.createdBy === actor) {
        throw new ForbiddenException("A different authorized person must approve this action");
      }
      if (decision && request.status !== "pending") throw new ConflictException("The requester must resubmit changes");
      const values: Partial<typeof approvalRequests.$inferInsert> = {};
      let note = input.note;
      if (kind === "reassign") {
        await requireMembership(tx, org, input.assignee, "write");
        if (needsSecondUser(request.type) && input.assignee === request.createdBy) throw new ForbiddenException("Assign another approver");
        values.assignedTo = input.assignee;
        note = input.assignee + (input.note ? " · " + input.note : "");
      } else if (kind === "resubmit" || kind === "edit_approve") {
        if (kind === "resubmit" && (request.status !== "changes_requested" || request.createdBy !== actor)) {
          throw new ForbiddenException("Only the requester can resubmit requested changes");
        }
        if ((kind === "edit_approve" || input.content) && !isReminder(request.type)) {
          throw new BadRequestException("Edit financial actions through a new requester proposal");
        }
        const previous = await approvalVersion(tx, request);
        const proposal = versionProposal(request, previous);
        if (kind === "resubmit" && !isReminder(request.type) && proposal.reason && input.note) proposal.reason = input.note;
        const captured = kind === "resubmit" ? await captureProposal(tx, org, proposal) : null;
        const future = captured ?? previous;
        values.version = request.version + 1;
        values.status = kind === "resubmit" ? "pending" : "approved";
        if (captured) {
          Object.assign(values, { amountPaise: captured.amountPaise, customerId: captured.customerId, invoiceId: captured.invoiceId,
            priority: captured.priority, expiresAt: new Date(Date.now() + 72 * 3_600_000) });
        }
        await tx.insert(approvalVersions).values({ organizationId: org, requestId: id, version: values.version, actorId: actor,
          payload: { ...future.payload, ...input.content }, evidence: future.evidence, fingerprint: future.fingerprint });
      } else {
        const statuses = { approve: "approved", reject: "rejected", request_changes: "changes_requested", cancel: "cancelled", expire: "expired" } as const;
        values.status = statuses[kind];
      }
      if (approving) {
        await requireMembership(tx, org, request.createdBy, "write");
        values.approvedBy = actor;
      }
      const [updated] = await tx.update(approvalRequests).set({ ...values, updatedAt: sql`clock_timestamp()` })
        .where(requestScope(org, id)).returning();
      await approvalEvent(tx, updated, actor, kind, note, key, hash);
      return { id, status: updated.status, version: updated.version };
    });
  }

  private async state(tx: Transaction, request: ApprovalRequest, status: Status, actor: string,
    outcome?: string, deliveryId?: string | null) {
    const [updated] = await tx.update(approvalRequests).set({ status, outcome, deliveryId,
      updatedAt: sql`clock_timestamp()` }).where(requestScope(request.organizationId, request.id)).returning();
    await approvalEvent(tx, updated, actor, status, outcome);
    return updated;
  }

  async runDue() {
    const { rows } = await this.db.execute<{ id: string; organizationId: string }>(sql`
      select a.id,a.organization_id as "organizationId" from payflow.approval_requests a
      where a.status='approved' or (a.status in ('pending','changes_requested')
        and (a.expires_at<=statement_timestamp() or ${reminderInvalid}))
      or (a.status='executing' and exists(select 1 from payflow.reminder_deliveries d
        where d.organization_id=a.organization_id and d.id=a.delivery_id and d.status in ('sent','failed','blocked')))
      order by a.updated_at,a.id limit 30`);
    for (const row of rows) {
      try { await this.db.transaction((tx) => this.process(tx, row.organizationId, row.id)); }
      catch { this.logger.warn("An approval remains queued after an infrastructure error."); }
    }
  }

  private async process(tx: Transaction, org: string, id: string) {
    const [request] = await tx.select().from(approvalRequests).where(requestScope(org, id)).for("update", { skipLocked: true });
    if (!request) return;
    const actor = request.approvedBy ?? request.createdBy;
    if (request.status === "executing" && request.deliveryId) {
      const [delivery] = await tx.select().from(reminderDeliveries)
        .where(and(eq(reminderDeliveries.organizationId, org), eq(reminderDeliveries.id, request.deliveryId)));
      if (delivery?.status === "sent") return this.state(tx, request, "executed", actor, "Email accepted for delivery");
      if (delivery?.status === "failed" || delivery?.status === "blocked") {
        return this.state(tx, request, "failed", actor, "Email " + delivery.status + "; review the delivery history");
      }
      return;
    }
    const expires = request.expiresAt.getTime() <= Date.now();
    if (expires && ["pending", "changes_requested", "approved"].includes(request.status)) {
      return this.state(tx, request, "expired", actor, "Authorization window expired");
    }
    if (request.status === "pending" || request.status === "changes_requested") {
      const { rows: [ineligible] } = await tx.execute(sql`select 1 from payflow.approval_requests a
        where a.organization_id=${org} and a.id=${id} and ${reminderInvalid}`);
      if (ineligible) return this.state(tx, request, "cancelled", actor, "Invoice or reminder is no longer eligible");
    }
    if (request.status !== "approved") return;
    const executing = await this.state(tx, request, "executing", actor);
    try {
      const result = await tx.transaction(async (savepoint) => {
        for (const user of [...new Set([request.createdBy, actor])].sort()) await requireMembership(savepoint, org, user, "write");
        if (!request.approvedBy || (needsSecondUser(request.type) && actor === request.createdBy) ||
          (request.assignedTo && request.assignedTo !== actor)) throw new ForbiddenException("Execution authorization is invalid");
        return executeApproval(savepoint, this.reconciliation, executing, await approvalVersion(savepoint, executing));
      });
      if (result.deliveryId) {
        await tx.update(approvalRequests).set(result).where(requestScope(org, id));
        await approvalEvent(tx, executing, actor, "delivery_queued", result.outcome);
      } else await this.state(tx, executing, "executed", actor, result.outcome);
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
      await this.state(tx, executing, "failed", actor, error.message.slice(0, 240));
    }
  }
}
