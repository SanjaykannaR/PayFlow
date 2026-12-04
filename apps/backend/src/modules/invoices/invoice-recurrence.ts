import type { IncomingMessage } from "node:http";
import { ConflictException, ForbiddenException, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { customers, recurringInvoices } from "@payflow/db/schema";
import { requireMembership, TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { daysBetween } from "../analytics/receivables-summary.js";
import { findInvoice, invoiceLines, lockInvoiceNumbers, saveDraft } from "./invoices.service.js";

type Headers = IncomingMessage["headers"];
type Schedule = typeof recurringInvoices.$inferSelect;
const scheduleScope = (org: string, id: string) => and(eq(recurringInvoices.organizationId, org), eq(recurringInvoices.invoiceId, id));

export function nextRunDate(date: string, months: number, anchor: number) {
  const result = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  result.setUTCMonth(result.getUTCMonth() + months);
  const end = new Date(result);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  result.setUTCDate(Math.min(anchor, end.getUTCDate()));
  return result.toISOString().slice(0, 10);
}

export class InvoiceRecurrence implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InvoiceRecurrence.name);
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  private timer?: NodeJS.Timeout;
  private dispatch?: Promise<void>;

  constructor(identity: Identity) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  onModuleInit() {
    const tick = () => {
      if (this.dispatch) return;
      this.dispatch = this.runDue().catch(() => this.logger.warn("A recurring invoice failed and remains eligible for retry"))
        .finally(() => { this.dispatch = undefined; });
    };
    this.timer = setInterval(tick, 30_000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.dispatch;
  }

  get(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      await findInvoice(tx, org, id);
      const [schedule] = await tx.select().from(recurringInvoices).where(scheduleScope(org, id));
      return { schedule: schedule ?? null };
    });
  }

  configure(headers: Headers, org: string, id: string, data: { frequencyMonths: number; nextRunOn: string; active: boolean }) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, org, id);
      if (data.active && invoice.status !== "issued") throw new ConflictException("An active recurrence requires an issued invoice");
      const values = { ...data, actorId, anchorDay: Number(data.nextRunOn.slice(8, 10)) };
      const [schedule] = await tx.insert(recurringInvoices).values({ ...values, organizationId: org, invoiceId: id })
        .onConflictDoUpdate({ target: [recurringInvoices.organizationId, recurringInvoices.invoiceId], set: values,
          setWhere: sql`${recurringInvoices.lastRunOn} is null or ${recurringInvoices.lastRunOn} < ${data.nextRunOn}` }).returning();
      if (!schedule) throw new ConflictException("Choose a date after the last completed occurrence");
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "invoice.recurrence_configured",
        metadata: { active: String(data.active), nextRunOn: data.nextRunOn } });
      return { schedule };
    });
  }

  async runDue(today = new Date().toISOString().slice(0, 10)) {
    const due = await this.db.select({ org: recurringInvoices.organizationId, id: recurringInvoices.invoiceId })
      .from(recurringInvoices).where(and(eq(recurringInvoices.active, true), sql`${recurringInvoices.nextRunOn} <= ${today}`))
      .orderBy(recurringInvoices.nextRunOn, recurringInvoices.invoiceId).limit(20);
    for (const { org, id } of due) {
      try {
        await this.db.transaction(async (tx) => {
          const [schedule] = await tx.select().from(recurringInvoices).where(scheduleScope(org, id)).for("update", { skipLocked: true });
          if (schedule?.active && schedule.nextRunOn <= today) await this.generate(tx, schedule);
        });
      } catch {
        this.logger.warn("A recurring invoice failed and remains eligible for retry");
      }
    }
  }

  private async pause(tx: Transaction, schedule: Schedule, reason: string) {
    await tx.update(recurringInvoices).set({ active: false }).where(scheduleScope(schedule.organizationId, schedule.invoiceId));
    await recordEvent(tx, { organizationId: schedule.organizationId, actorId: schedule.actorId,
      resourceId: schedule.invoiceId, action: "invoice.recurrence_paused", metadata: { reason } });
  }

  private async generate(tx: Transaction, schedule: Schedule) {
    const { organizationId: org, invoiceId, actorId, nextRunOn } = schedule;
    try { await requireMembership(tx, org, actorId, "write"); }
    catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      return this.pause(tx, schedule, "role_changed");
    }
    await lockInvoiceNumbers(tx, org);
    const source = await findInvoice(tx, org, invoiceId, true);
    const [customer] = await tx.select({ archivedAt: customers.archivedAt })
      .from(customers).where(and(eq(customers.organizationId, org), eq(customers.id, source.customerId))).for("share");
    if (source.status !== "issued" || customer.archivedAt) return this.pause(tx, schedule, "template_ineligible");
    const items = await invoiceLines(tx, org, invoiceId);
    const terms = source.paymentTermsDays ?? Math.max(0, Math.min(365, daysBetween(source.issuedAt!.toISOString().slice(0, 10), source.dueDate)));
    const draft = await saveDraft(tx, org, actorId, {
      customerId: source.customerId, number: null, dueDate: null, paymentTermsDays: terms, notes: source.notes,
      sellerGstin: source.sellerGstin, sellerAddress: source.sellerAddress, placeOfSupply: source.placeOfSupply, gstMode: source.gstMode,
      items, totalPaise: source.totalPaise, taxPaise: source.taxPaise, discountPaise: source.discountPaise,
    }, { effectiveOn: nextRunOn });
    await tx.update(recurringInvoices).set({ lastDraftId: draft.id, lastRunOn: nextRunOn,
      nextRunOn: nextRunDate(nextRunOn, schedule.frequencyMonths, schedule.anchorDay) }).where(scheduleScope(org, invoiceId));
    await recordEvent(tx, { organizationId: org, actorId, resourceId: invoiceId,
      action: "invoice.recurring_draft_created", metadata: { draftId: draft.id, scheduledOn: nextRunOn } });
  }
}
