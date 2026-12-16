import type { IncomingMessage } from "node:http";
import { ConflictException, ForbiddenException, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { auditEvents, collectionFollowUps, collectionRuns, reminderDrafts } from "@payflow/db/schema";
import { TenantAccess, requireMembership, type Identity, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { assignedContext, hasRecentDraft, recoverDraftApproval, requestDisputeReview, todayUtc, type Language } from "./collection-policy.js";
import type { CollectionsService } from "./collections.service.js";

type FollowUp = typeof collectionFollowUps.$inferSelect;
type Status = FollowUp["status"];
type Headers = IncomingMessage["headers"];
const scope = (org: string, id: string) => and(eq(collectionFollowUps.organizationId, org), eq(collectionFollowUps.invoiceId, id));
const due = sql`${collectionFollowUps.status} in ('scheduled','running') and ${collectionFollowUps.dueAt} <= clock_timestamp()`;

export class CollectionScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  private readonly logger = new Logger(CollectionScheduler.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(identity: Identity, private readonly collections: CollectionsService) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  onModuleInit() {
    if (process.env.PAYFLOW_COLLECTION_SCHEDULER === "0") return;
    const tick = () => {
      if (this.active) return;
      this.active = this.runDue().catch(() => this.logger.warn("Collection follow-ups remain queued for recovery."))
        .finally(() => { this.active = undefined; });
    };
    this.timer = setInterval(tick, 15_000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.active;
  }

  configure(headers: Headers, org: string, id: string, date: string, language: Language) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, org, id);
      if (date < todayUtc() || invoice.status !== "issued" || invoice.balancePaise <= 0n) {
        throw new ConflictException("Schedule an open issued invoice for today or a future date");
      }
      const values = { actorId, scheduledOn: date, language, status: "scheduled" as const, attempts: 0, runId: null,
        dueAt: sql`${date}::date::timestamp at time zone 'UTC'`, updatedAt: sql`clock_timestamp()` };
      const [saved] = await tx.insert(collectionFollowUps).values({ organizationId: org, invoiceId: id, ...values })
        .onConflictDoUpdate({ target: [collectionFollowUps.organizationId, collectionFollowUps.invoiceId], set: values,
          setWhere: sql`${collectionFollowUps.status}<>'running'` }).returning();
      if (!saved) throw new ConflictException("This follow-up is already running");
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "collections.follow_up_scheduled",
        metadata: { scheduledOn: date, language } });
      return saved;
    });
  }

  cancel(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const [cancelled] = await tx.update(collectionFollowUps).set({ status: "cancelled", updatedAt: sql`clock_timestamp()` })
        .where(and(scope(org, id), eq(collectionFollowUps.status, "scheduled"))).returning();
      if (!cancelled) throw new ConflictException("Only a pending follow-up can be cancelled");
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "collections.follow_up_cancelled", metadata: {} });
      return cancelled;
    });
  }

  private async state(tx: Transaction, follow: FollowUp, status: Status, reason: string) {
    const { organizationId: org, invoiceId: id } = follow;
    await tx.update(collectionFollowUps).set({ status, updatedAt: sql`clock_timestamp()`,
      ...(status === "scheduled" ? { dueAt: sql`clock_timestamp() + make_interval(mins => ${follow.attempts === 1 ? 1 : 5})` } : {}),
    }).where(scope(org, id));
    await recordEvent(tx, { organizationId: org, actorId: follow.actorId, resourceId: id,
      action: "collections.follow_up_" + status, metadata: { reason, attempts: String(follow.attempts), ...(follow.runId ? { runId: follow.runId } : {}) } });
  }

  private async claim(tx: Transaction, org: string, id: string) {
    const [follow] = await tx.select().from(collectionFollowUps).where(and(scope(org, id), due)).for("update", { skipLocked: true });
    if (!follow) return null;
    if (follow.status === "running" && follow.runId) {
      const [prior] = await tx.select().from(collectionRuns).where(and(eq(collectionRuns.organizationId, org), eq(collectionRuns.id, follow.runId))).for("update");
      const [draft] = await tx.select().from(reminderDrafts)
        .where(and(eq(reminderDrafts.organizationId, org), eq(reminderDrafts.runId, follow.runId)));
      const [review] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, org),
        eq(auditEvents.resourceId, prior.id), eq(auditEvents.action, "collections.dispute_review_requested"))).limit(1);
      if (draft && !draft.approvalRequestedAt) await recoverDraftApproval(tx, prior, draft);
      if (!prior.finishedAt) {
        await tx.update(collectionRuns).set({ finishedAt: sql`clock_timestamp()`, outcome: review ? "dispute_review" : "worker_interrupted" })
          .where(and(eq(collectionRuns.organizationId, org), eq(collectionRuns.id, prior.id)));
        await recordEvent(tx, { organizationId: org, actorId: follow.actorId, resourceId: prior.id,
          action: "collections.run_finished", metadata: { outcome: review ? "dispute_review" : "worker_interrupted" } });
      }
      const status = draft ? "drafted" : review || ["dispute_review", "ineligible"].includes(prior.outcome ?? "")
        ? "review" : follow.attempts >= 3 ? "failed" : "scheduled";
      await this.state(tx, follow, status, "reconciled_previous_run");
      return null;
    }

    try { await requireMembership(tx, org, follow.actorId, "write", false, "agents"); }
    catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      await this.state(tx, follow, "review", "actor_role_changed");
      return null;
    }
    const context = await assignedContext(tx, { organizationId: org, invoiceId: id });
    if (context.eligibility !== "eligible" && context.eligibility !== "disputed") {
      await this.state(tx, follow, "review", context.eligibility);
      return null;
    }
    if (context.eligibility === "eligible" && await hasRecentDraft(tx,
      { organizationId: org, invoiceId: id }, context.customer.email!, context.invoice.balancePaise)) {
      await this.state(tx, follow, "review", "recent_draft");
      return null;
    }
    const reservation = await this.collections.reserveRun(tx, org, id, follow.actorId, follow.language, "scheduled");
    if (context.eligibility === "disputed") {
      const [run] = await tx.update(collectionRuns).set({ outcome: "dispute_review", finishedAt: sql`clock_timestamp()` })
        .where(and(eq(collectionRuns.organizationId, org), eq(collectionRuns.id, reservation.runId))).returning();
      await requestDisputeReview(tx, run);
      await tx.update(collectionFollowUps).set({ runId: run.id }).where(scope(org, id));
      await this.state(tx, { ...follow, runId: run.id }, "review", "disputed");
      return null;
    }
    const [claimed] = await tx.update(collectionFollowUps).set({ runId: reservation.runId, status: "running", attempts: follow.attempts + 1,
      dueAt: sql`clock_timestamp()+interval '6 minutes'`, updatedAt: sql`clock_timestamp()` }).where(scope(org, id)).returning();
    return { follow: claimed, token: reservation.capability! };
  }

  async runDue() {
    const candidates = await this.db.select({ org: collectionFollowUps.organizationId, id: collectionFollowUps.invoiceId })
      .from(collectionFollowUps).where(due).orderBy(collectionFollowUps.dueAt).limit(8);
    for (const { org, id } of candidates) {
      try {
        const claim = await this.db.transaction((tx) => this.claim(tx, org, id));
        if (!claim) continue;
        const { status } = await this.collections.dispatch(org, claim.follow.runId!, claim.token);
        await this.db.transaction(async (tx) => {
          const [current] = await tx.select().from(collectionFollowUps).where(and(scope(org, id),
            eq(collectionFollowUps.status, "running"), eq(collectionFollowUps.runId, claim.follow.runId!))).for("update");
          if (current) await this.state(tx, current,
            status !== "failed" ? status : current.attempts >= 3 ? "failed" : "scheduled", "agent_run_finished");
        });
      } catch (error) {
        if (!(error instanceof NotFoundException)) this.logger.warn("A collection follow-up will be retried or recovered.");
      }
    }
  }
}
