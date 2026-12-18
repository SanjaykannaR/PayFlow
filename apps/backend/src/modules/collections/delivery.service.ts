import type { IncomingMessage } from "node:http";
import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { and, asc, drizzle, eq, sql } from "@payflow/db/queries";
import { reminderApprovals, reminderDeliveries, reminderDeliveryAttempts } from "@payflow/db/schema";
import nodemailer from "nodemailer";
import { requireMembership, TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { lockDraft, requireCurrentDraftBalance, requireReminderEligibility } from "./reminders.service.js";

type Delivery = typeof reminderDeliveries.$inferSelect;
type Approval = typeof reminderApprovals.$inferSelect;
export type DeliveryJob = { organizationId: string; deliveryId: string };
type SendMail = (approval: Approval, messageId: string) => Promise<"sent" | "failed" | "uncertain">;
const stranded = sql`${reminderDeliveries.status} = 'sending' and ${reminderDeliveries.updatedAt} < clock_timestamp() - interval '2 minutes'`;
const deliveryScope = ({ organizationId, deliveryId }: DeliveryJob) =>
  and(eq(reminderDeliveries.organizationId, organizationId), eq(reminderDeliveries.id, deliveryId));
const messageIdFor = (org: string, delivery: string) => `<${org}.${delivery}@reminders.payflow.local>`;

function smtpAdapter(): SendMail {
  if (process.env.PAYFLOW_DISABLE_REMINDER_DELIVERY === "1") return async () => "failed";
  const url = new URL(process.env.SMTP_URL!);
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw new Error("Invalid SMTP protocol");
  const secure = url.protocol === "smtps:";
  const config = nodemailer.createTransport({ host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || (secure ? 465 : 587)), secure,
    auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
    requireTLS: url.searchParams.get("requireTLS") === "true", connectionTimeout: 10_000,
    greetingTimeout: 10_000, socketTimeout: 30_000, disableFileAccess: true, disableUrlAccess: true });
  return async (approval, messageId) => {
    try {
      const result = await config.sendMail({ from: process.env.REMINDER_EMAIL_FROM ?? process.env.IDENTITY_EMAIL_FROM,
        to: [{ name: "", address: approval.recipient }], subject: approval.subject, text: approval.body, messageId });
      return result.accepted.length === 1 ? "sent" : "failed";
    } catch (cause) {
      // An explicit SMTP negative reply confirms non-acceptance. Connection loss can be ambiguous.
      const code = (cause as { responseCode?: number } | null)?.responseCode;
      return typeof code === "number" && code >= 400 && code < 600 ? "failed" : "uncertain";
    }
  };
}

async function approvalFor(tx: Transaction, org: string, approval: string) {
  const [row] = await tx.select().from(reminderApprovals)
    .where(and(eq(reminderApprovals.organizationId, org), eq(reminderApprovals.id, approval)));
  if (!row) throw new NotFoundException("Reminder approval not found");
  return row;
}

export async function approvedPayload(tx: Transaction, org: string, approval: Approval) {
  if (process.env.PAYFLOW_DISABLE_REMINDER_DELIVERY === "1") {
    throw new ConflictException("Reminder delivery is disabled in this deployment");
  }
  const { draft, invoice, recipient } = await lockDraft(tx, org, approval.draftId, approval.revision);
  const current = await approvalFor(tx, org, approval.id);
  if (current.invalidatedAt || recipient !== current.recipient || draft.recipient !== current.recipient ||
    draft.subject !== current.subject || draft.body !== current.body) throw new ConflictException("Reminder approval is stale");
  await requireReminderEligibility(tx, org, invoice);
  requireCurrentDraftBalance(draft, invoice.balancePaise);
  if (process.env.REMINDER_SANDBOX_ONLY === "1" && !/@[^@]+\.(?:test|invalid)$/i.test(current.recipient)) {
    throw new ConflictException("Sandbox delivery requires a synthetic recipient");
  }
  return { current, customerId: invoice.customerId };
}

async function withinCommunicationLimit(tx: Transaction, org: string, customer: string, delivery: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"collection-send:" + org + ":" + customer},0))`);
  const { rows } = await tx.execute(sql`
    select l.id from payflow.reminder_deliveries l
    join payflow.reminder_deliveries own on own.organization_id=l.organization_id and own.id=${delivery}
    join payflow.reminder_approvals a on a.organization_id=l.organization_id and a.id=l.approval_id
    join payflow.reminder_drafts d on d.organization_id=a.organization_id and d.id=a.draft_id
    join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
    join payflow.invoices i on i.organization_id=r.organization_id and i.id=r.invoice_id
    where l.organization_id=${org} and i.customer_id=${customer} and l.id<>own.id
      and l.updated_at>clock_timestamp()-interval '72 hours'
      and (l.status in ('sent','uncertain') or (l.status='sending' and (l.updated_at,l.id)<(own.updated_at,own.id)))
    limit 1
  `);
  return rows.length === 0;
}

async function outcome(tx: Transaction, delivery: Delivery, approval: Approval, state: Delivery["status"],
  actorId: string, reason: string, evidence?: string) {
  const { id: deliveryId, organizationId } = delivery;
  await tx.update(reminderDeliveries).set({ status: state, updatedAt: sql`clock_timestamp()` })
    .where(deliveryScope({ organizationId, deliveryId }));
  await tx.update(reminderDeliveryAttempts).set({ completedAt: sql`coalesce(${reminderDeliveryAttempts.completedAt}, clock_timestamp())` }).where(and(
    eq(reminderDeliveryAttempts.organizationId, organizationId), eq(reminderDeliveryAttempts.deliveryId, deliveryId),
  ));
  await recordEvent(tx, { organizationId, actorId, resourceId: approval.draftId, action: `collections.delivery_${state}`,
    metadata: { deliveryId, approvalId: approval.id, reason, ...(evidence ? { evidence } : {}) } });
}

export class DeliveryService {
  private readonly db: ReturnType<typeof drizzle>;
  private readonly access: TenantAccess;

  constructor(identity: Identity, private readonly sendMail = smtpAdapter()) {
    this.db = drizzle(identity.pool);
    this.access = new TenantAccess(identity);
  }

  submit(headers: IncomingMessage["headers"], organizationId: string, draftId: string, approvalId: string, key: string) {
    return this.access.within(headers, organizationId, "write", async (tx, actorId) => {
      const approval = await approvalFor(tx, organizationId, approvalId);
      if (approval.draftId !== draftId) throw new NotFoundException("Reminder approval not found");
      // Serialize approved sends with revision edits and other sends for the same draft.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${organizationId}/${key}`}, 0))`);
      const [replay] = await tx.select().from(reminderDeliveries).where(and(eq(reminderDeliveries.organizationId, organizationId),
        eq(reminderDeliveries.idempotencyKey, key)));
      if (replay) {
        if (replay.approvalId !== approvalId || replay.actorId !== actorId) throw new ConflictException("Delivery key already used");
        return { deliveryId: replay.id };
      }
      await approvedPayload(tx, organizationId, approval);
      const [delivery] = await tx.insert(reminderDeliveries).values({ organizationId, approvalId, actorId, idempotencyKey: key })
        .onConflictDoNothing().returning();
      if (!delivery) throw new ConflictException("This approval already has a delivery");
      await recordEvent(tx, { organizationId, actorId, resourceId: draftId, action: "collections.delivery_queued",
        metadata: { deliveryId: delivery.id, approvalId } });
      return { deliveryId: delivery.id };
    });
  }

  pending() {
    return this.db.select({ organizationId: reminderDeliveries.organizationId, deliveryId: reminderDeliveries.id })
      .from(reminderDeliveries).where(sql`${reminderDeliveries.status} = 'queued' or (${stranded})`)
      .orderBy(asc(reminderDeliveries.updatedAt), asc(reminderDeliveries.id)).limit(100);
  }

  async process(input: DeliveryJob) {
    const messageId = messageIdFor(input.organizationId, input.deliveryId);
    const claimed = await this.db.transaction(async (tx) => {
      const [delivery] = await tx.update(reminderDeliveries).set({ status: "sending", updatedAt: sql`clock_timestamp()` })
        .where(and(deliveryScope(input), eq(reminderDeliveries.status, "queued"))).returning();
      if (!delivery) {
        const [stalled] = await tx.select().from(reminderDeliveries).where(and(deliveryScope(input), stranded)).for("update");
        if (stalled) await outcome(tx, stalled, await approvalFor(tx, stalled.organizationId, stalled.approvalId),
          "uncertain", stalled.actorId, "worker_interrupted");
        return undefined;
      }
      await tx.insert(reminderDeliveryAttempts).values({ ...input, messageId });
      return delivery;
    });
    if (!claimed) return;

    await this.db.transaction(async (tx) => {
      const [delivery] = await tx.select().from(reminderDeliveries).where(and(deliveryScope(input),
        eq(reminderDeliveries.status, "sending"))).for("update");
      if (!delivery) return;
      const { organizationId, actorId } = delivery;
      const approval = await approvalFor(tx, organizationId, delivery.approvalId);
      let approved: Approval;
      try {
        const { rows: [center] } = await tx.execute<{ requester: string; status: string; live: boolean }>(sql`
          select created_by as requester,status,expires_at>clock_timestamp() as live from payflow.approval_requests
          where organization_id=${organizationId} and delivery_id=${delivery.id}`);
        if (center && (center.status !== "executing" || !center.live)) throw new ConflictException("Approval authorization expired");
        for (const actor of [...new Set([actorId, approval.actorId])].sort()) {
          await requireMembership(tx, organizationId, actor, "write");
        }
        if (center && center.requester !== actorId && center.requester !== approval.actorId) {
          await requireMembership(tx, organizationId, center.requester, "write", false, "agents");
        }
        const { current, customerId } = await approvedPayload(tx, organizationId, approval);
        if (!await withinCommunicationLimit(tx, organizationId, customerId, delivery.id)) {
          await outcome(tx, delivery, approval, "blocked", actorId, "customer_communication_window");
          return;
        }
        approved = current;
      } catch (error) {
        if (!(error instanceof ForbiddenException || error instanceof ConflictException || error instanceof NotFoundException)) throw error;
        await outcome(tx, delivery, approval, "blocked", actorId,
          error instanceof ForbiddenException ? "permission_revoked" : "approval_or_invoice_changed");
        return;
      }
      let result: "sent" | "failed" | "uncertain";
      try { result = await this.sendMail(approved, messageId); }
      catch { result = "uncertain"; }
      await outcome(tx, delivery, approval, result, actorId, `smtp_${result}`);
    });
  }

  status(headers: IncomingMessage["headers"], organizationId: string, deliveryId: string) {
    return this.access.within(headers, organizationId, "owner_read", async (tx) => {
      const [row] = await tx.select({ deliveryId: reminderDeliveries.id, status: reminderDeliveries.status,
        messageId: reminderDeliveryAttempts.messageId, updatedAt: reminderDeliveries.updatedAt }).from(reminderDeliveries)
        .leftJoin(reminderDeliveryAttempts, and(eq(reminderDeliveryAttempts.organizationId, reminderDeliveries.organizationId),
          eq(reminderDeliveryAttempts.deliveryId, reminderDeliveries.id))).where(deliveryScope({ organizationId, deliveryId }));
      if (!row) throw new NotFoundException("Reminder delivery not found");
      return row;
    });
  }

  reconcile(headers: IncomingMessage["headers"], organizationId: string, deliveryId: string,
    result: "delivered" | "not_delivered", evidence: string) {
    return this.access.within(headers, organizationId, "write", async (tx, actorId) => {
      const [row] = await tx.select().from(reminderDeliveries).where(deliveryScope({ organizationId, deliveryId })).for("update");
      if (!row) throw new NotFoundException("Reminder delivery not found");
      if (row.status !== "uncertain") throw new ConflictException("Only uncertain deliveries can be reconciled");
      const status = result === "delivered" ? "sent" : "failed";
      await outcome(tx, row, await approvalFor(tx, organizationId, row.approvalId), status, actorId, "operator_reconciled", evidence);
      return { deliveryId, status };
    });
  }
}
