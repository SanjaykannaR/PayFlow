import type { IncomingMessage } from "node:http";
import { Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { customers, riskAssessments, riskSchedules, riskThresholds, type RiskCategory } from "@payflow/db/schema";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { assessLocked, assessmentScope, evidenceFor, scheduleScope, serializeAssessment, tenantThresholds } from "./risk-assessment.js";
import { riskDirectory, riskDashboard, riskRecords, riskTimeline, todayUtc } from "./risk-queries.js";
import { cachedExplanation, explanationEnabled, riskAdvice } from "./risk-explanation.js";

type Headers = IncomingMessage["headers"];

async function lockedAssessment(tx: Transaction, org: string, id: string, date: string, scheduled: boolean) {
  const condition = and(scheduleScope(org, id), scheduled ? sql`${riskSchedules.dueAt} <= clock_timestamp()` : undefined);
  const query = tx.select().from(riskSchedules).where(condition);
  const [schedule] = scheduled ? await query.for("update", { skipLocked: true }) : await query.for("update");
  if (!schedule) {
    if (scheduled) return null;
    throw new NotFoundException("Risk customer not found");
  }
  const [customer] = await tx.select({ archivedAt: customers.archivedAt }).from(customers)
    .where(and(eq(customers.organizationId, org), eq(customers.id, id)));
  return assessLocked(tx, schedule, Boolean(customer.archivedAt), date);
}

export class RiskService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RiskService.name);
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  private timer?: NodeJS.Timeout;
  private dispatch?: Promise<void>;

  constructor(identity: Identity) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  onModuleInit() {
    if (process.env.PAYFLOW_RISK_SCHEDULER === "0") return;
    const tick = () => {
      if (this.dispatch) return;
      this.dispatch = this.runDue().then(() => {})
        .catch(() => this.logger.warn("Risk schedule dispatch failed and will retry."))
        .finally(() => { this.dispatch = undefined; });
    };
    this.timer = setInterval(tick, 15_000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.dispatch;
  }

  async runDue(date = todayUtc()) {
    const due = await this.db.select({ org: riskSchedules.organizationId, customer: riskSchedules.customerId })
      .from(riskSchedules).where(sql`${riskSchedules.dueAt} <= clock_timestamp()`)
      .orderBy(riskSchedules.dueAt, riskSchedules.organizationId, riskSchedules.customerId).limit(100);
    for (const { org, customer } of due) {
      try { await this.db.transaction((tx) => lockedAssessment(tx, org, customer, date, true)); }
      catch {
        this.logger.warn("A risk assessment failed and remains due.");
        // Cool off the failed row so it does not starve subsequent customers.
        await this.db.execute(sql`update payflow.risk_schedules set due_at=clock_timestamp()+interval '1 minute'
          where organization_id=${org} and customer_id=${customer} and due_at<=clock_timestamp()`);
      }
    }
    return due.length;
  }

  dashboard(headers: Headers, org: string) {
    return this.access.within(headers, org, "read", (tx) => riskDashboard(tx, org, todayUtc()), { isolationLevel: "repeatable read" });
  }

  directory(headers: Headers, org: string, limit: number, after?: string, category?: RiskCategory | "pending", q?: string) {
    return this.access.within(headers, org, "read", (tx) => riskDirectory(tx, org, limit, after, category, q));
  }

  assessment(headers: Headers, org: string, customer: string) {
    return this.access.within(headers, org, "write", async (tx) => {
      const assessment = await lockedAssessment(tx, org, customer, todayUtc(), false);
      return { assessment: assessment ? serializeAssessment(assessment) : null };
    });
  }

  snapshot(headers: Headers, org: string, customer: string, id: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [saved] = await tx.select().from(riskAssessments).where(assessmentScope(org, customer, id));
      if (!saved) throw new NotFoundException("Risk assessment not found");
      return serializeAssessment(saved);
    });
  }

  detail(headers: Headers, org: string, id: string, before?: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [customer] = await tx.select({ id: customers.id, name: customers.name, archivedAt: customers.archivedAt })
        .from(customers).where(and(eq(customers.organizationId, org), eq(customers.id, id)));
      if (!customer) throw new NotFoundException("Risk customer not found");
      const [schedule] = await tx.select({ id: riskSchedules.latestAssessmentId, pending: sql<boolean>`${riskSchedules.dueAt}<=clock_timestamp()` })
        .from(riskSchedules).where(scheduleScope(org, id));
      const [latest] = schedule?.id ? await tx.select().from(riskAssessments).where(assessmentScope(org, id, schedule.id)) : [];
      const date = todayUtc();
      const recent = (await evidenceFor(tx, org, id, date)).invoices.filter((row) => row.settledOn)
        .sort((a, b) => b.settledOn!.localeCompare(a.settledOn!) || a.id.localeCompare(b.id)).slice(0, 12);
      return {
        customer, pending: schedule?.pending ?? false, assessment: latest ? serializeAssessment(latest) : null,
        timeline: await riskTimeline(tx, org, id, before),
        records: { ...await riskRecords(tx, org, id, date), payments: recent },
        recommendedActions: latest ? riskAdvice(latest.result) : [],
        agent: { enabled: explanationEnabled(), report: latest ? await cachedExplanation(tx, org, latest) : null },
      };
    }, { isolationLevel: "repeatable read" });
  }

  configure(headers: Headers, org: string, mediumFrom: number, highFrom: number) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"risk-thresholds:" + org},0))`);
      const previous = await tenantThresholds(tx, org);
      if (previous.mediumFrom === mediumFrom && previous.highFrom === highFrom) return previous;
      const next = { mediumFrom, highFrom, revision: previous.revision + 1 };
      await tx.insert(riskThresholds).values({ organizationId: org, ...next })
        .onConflictDoUpdate({ target: riskThresholds.organizationId, set: next });
      await tx.execute(sql`update payflow.risk_schedules s set due_at=least(s.due_at,clock_timestamp())
        from payflow.customers c where s.organization_id=${org} and c.organization_id=s.organization_id and c.id=s.customer_id
        and c.archived_at is null`);
      await recordEvent(tx, { organizationId: org, resourceId: org, actorId: actor, action: "risk.thresholds_changed",
        metadata: { revision: String(next.revision), mediumFrom: String(mediumFrom), highFrom: String(highFrom) } });
      return next;
    });
  }
}
