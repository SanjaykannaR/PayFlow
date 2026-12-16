import { BadRequestException, NotFoundException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { member, reportConfigurations } from "@payflow/db/schema";
import { allows } from "@payflow/db/permissions";
import { TenantAccess, requireMembership, type Identity } from "../identity/tenant-access.js";
import { pollScheduledJobs } from "../receivables/scheduler.js";
import { object, requiredText } from "../receivables/input.js";
import { recordEvent } from "../receivables/audit.js";
import { filters, kind, restricted } from "./report-input.js";
import { generate } from "./report-service.js";

export class ReportConfigurations {
  private readonly db;
  private readonly access;
  private stop?: () => Promise<void>;
  constructor(identity: Identity) {
    this.db = drizzle(identity.pool);
    this.access = new TenantAccess(identity);
  }
  onModuleInit() {
    if (process.env.PAYFLOW_REPORT_WORKER !== "0") {
      this.stop = pollScheduledJobs(60_000, () => this.runDue(), () => console.error("Internal report generation failed"));
    }
  }
  async onApplicationShutdown() { await this.stop?.(); }
  list(headers: Parameters<TenantAccess["within"]>[0], org: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      const rows = await tx.select().from(reportConfigurations).where(and(eq(reportConfigurations.organizationId, org),
        eq(reportConfigurations.actorId, actor))).orderBy(reportConfigurations.name).limit(100);
      const [caller] = await tx.select({role:member.role}).from(member)
        .where(and(eq(member.organizationId,org),eq(member.userId,actor)));
      return rows.filter(row => !restricted(kind(row.kind)) ||
        allows(caller.role, row.kind === "activity" ? "agents" : "workflows"));
    });
  }
  save(headers: Parameters<TenantAccess["within"]>[0], org: string, raw: unknown) {
    const input = object(raw, ["name", "kind", "filters", "daily"]);
    const type = kind(requiredText(input.kind, "kind", 40));
    const name = requiredText(input.name, "name", 80);
    if (typeof input.daily !== "boolean") throw new BadRequestException("daily must be a boolean");
    const parsed = filters(input.filters);
    if (parsed.format || parsed.page !== 1) throw new BadRequestException("Save filters without export format or page");
    if (type === "forecast" && (parsed.customer || parsed.status || parsed.risk)) throw new BadRequestException("Cash forecasts require organization-wide filters");
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await requireMembership(tx,org,actor,"write",false,type === "activity" ? "agents" : type === "workflows" ? "workflows" : "reports");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${org + ":" + actor + ":reports"},0))`);
      const saved = { from: parsed.period.from, to: parsed.period.to, customer: parsed.customer, status: parsed.status, risk: parsed.risk };
      const existing = await tx.select().from(reportConfigurations).where(and(eq(reportConfigurations.organizationId, org),
        eq(reportConfigurations.actorId, actor)));
      if (existing.length >= 100 && !existing.some(row => row.name === name)) throw new BadRequestException("Maximum 100 saved reports");
      const [row] = await tx.insert(reportConfigurations).values({ organizationId: org, actorId: actor, name, kind: type, filters: saved,
        nextAt: input.daily ? new Date() : null }).onConflictDoUpdate({
          target: [reportConfigurations.organizationId, reportConfigurations.actorId, reportConfigurations.name],
          set: { kind: type, filters: saved, nextAt: input.daily ? new Date() : null, summary: null, generatedAt: null },
        }).returning();
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: row.id, action: "report.configuration_saved", metadata: { kind: type } });
      return row;
    });
  }
  remove(headers: Parameters<TenantAccess["within"]>[0], org: string, id: string) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      const rows = await tx.delete(reportConfigurations).where(and(eq(reportConfigurations.organizationId, org),
        eq(reportConfigurations.actorId, actor), eq(reportConfigurations.id, id))).returning();
      if (!rows.length) throw new NotFoundException("Saved report not found");
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id, action: "report.configuration_deleted", metadata: {} });
      return { deleted: true };
    });
  }
  async runDue() {
    await this.db.transaction(async tx => {
      const rows = await tx.select().from(reportConfigurations).where(sql`${reportConfigurations.nextAt} <= now()`)
        .orderBy(reportConfigurations.nextAt).limit(5).for("update", { skipLocked: true });
      for (const row of rows) {
        const type = kind(row.kind);
        // Role revocation disables the schedule in the same transaction.
        try { await requireMembership(tx, row.organizationId, row.actorId, "write",false,type === "activity" ? "agents" : type === "workflows" ? "workflows" : "reports"); }
        catch {
          await tx.update(reportConfigurations).set({ nextAt: null, summary: { error: "Owner or admin role required" } })
            .where(and(eq(reportConfigurations.organizationId, row.organizationId), eq(reportConfigurations.id, row.id)));
          continue;
        }
        const saved = filters(row.filters);
        const days = Math.round((Date.parse(saved.period.to) - Date.parse(saved.period.from)) / 86400000);
        const to = new Date().toISOString().slice(0, 10);
        const from = new Date(Date.parse(to) - days * 86400000).toISOString().slice(0, 10);
        const report = await generate(tx, row.organizationId, type, filters({ ...row.filters as object, from, to }));
        await tx.update(reportConfigurations).set({ generatedAt: new Date(), summary: report,
          nextAt: new Date(Date.now() + 86400000) }).where(and(eq(reportConfigurations.organizationId, row.organizationId), eq(reportConfigurations.id, row.id)));
        await recordEvent(tx, { organizationId: row.organizationId, actorId: row.actorId, resourceId: row.id,
          action: "report.generated", metadata: { kind: type, periodEnd: to } });
      }
    }, { isolationLevel: "repeatable read" });
  }
}

