import type { IncomingMessage } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { and, asc, drizzle, eq, gt, sql } from "@payflow/db/queries";
import { auditEvents, collectionRuns, customers, disputes, reminderDraftHistory, reminderDrafts } from "@payflow/db/schema";
import { parseCustomerInput } from "../customers/customer-input.js";
import { requireMembership, TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { identifier, object, page } from "../receivables/input.js";
import { reminderContent } from "./reminder-input.js";

function capabilityHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function runRows(tx: Transaction) {
  return tx.select({ id: collectionRuns.id, invoiceId: collectionRuns.invoiceId, draftId: reminderDrafts.id,
    createdAt: collectionRuns.createdAt, status: sql<"drafted" | "failed" | "running">`case
      when ${reminderDrafts.id} is not null then 'drafted'
      when ${collectionRuns.finishedAt} is not null or ${collectionRuns.expiresAt} <= clock_timestamp() then 'failed'
      else 'running' end`,
  }).from(collectionRuns).leftJoin(reminderDrafts, and(eq(reminderDrafts.organizationId, collectionRuns.organizationId),
    eq(reminderDrafts.runId, collectionRuns.id)));
}

export class CollectionsService {
  private readonly db: ReturnType<typeof drizzle>;
  private readonly access: TenantAccess;

  constructor(identity: Identity, private readonly requestDraft: typeof fetch = fetch) {
    this.db = drizzle(identity.pool);
    this.access = new TenantAccess(identity);
  }

  // The orchestrator passes the capability directly to the AI service.
  startRun(headers: IncomingMessage["headers"], org: string, invoice: string, idempotencyKey?: string) {
    const organizationId = identifier(org, "organizationId");
    const invoiceId = identifier(invoice, "invoiceId");
    return this.access.within(headers, organizationId, "write", async (tx, actorId) => {
      await findInvoice(tx, organizationId, invoiceId);
      const capability = randomBytes(32).toString("base64url");
      const [run] = await tx.insert(collectionRuns).values({ organizationId, invoiceId, actorId,
        idempotencyKey, capabilityHash: capabilityHash(capability), expiresAt: sql`now() + interval '5 minutes'` })
        .onConflictDoNothing({ target: [collectionRuns.organizationId, collectionRuns.idempotencyKey] })
        .returning({ id: collectionRuns.id });
      if (!run) {
        const [previous] = await tx.select().from(collectionRuns).where(and(
          eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.idempotencyKey, idempotencyKey!),
        ));
        if (previous.invoiceId !== invoiceId || previous.actorId !== actorId) {
          throw new ConflictException("Idempotency key already belongs to a different submission");
        }
        return { runId: previous.id, capability: undefined };
      }
      await recordEvent(tx, { organizationId, actorId, action: "collections.run_started", resourceId: run.id,
        metadata: { invoiceId } });
      return { runId: run.id, capability };
    });
  }

  async submit(headers: IncomingMessage["headers"], organizationId: string, invoiceId: string, key: string) {
    const endpoint = new URL("/internal/collections/draft", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
    const { runId, capability } = await this.startRun(headers, organizationId, invoiceId, key);
    if (!capability) return { runId };

    let outcome = "upstream_error";
    try {
      const response = await this.requestDraft(endpoint, { method: "POST", redirect: "error",
        headers: { Authorization: `Bearer ${capability}` }, signal: AbortSignal.timeout(90_000) });
      outcome = response.ok ? "upstream_completed" : response.status === 409 ? "ineligible" : "upstream_error";
      await response.body?.cancel();
    } catch {
      // Reconcile against the persisted draft even if the response was lost.
    }

    await this.db.transaction(async (tx) => {
      const [run] = await tx.update(collectionRuns).set({ finishedAt: sql`clock_timestamp()` })
        .where(and(eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.id, runId))).returning();
      const [draft] = await tx.select({ id: reminderDrafts.id }).from(reminderDrafts).where(and(
        eq(reminderDrafts.organizationId, organizationId), eq(reminderDrafts.runId, runId),
      ));
      await recordEvent(tx, { organizationId, actorId: run.actorId, resourceId: runId,
        action: "collections.run_finished", metadata: { status: draft ? "drafted" : "failed", outcome } });
    });
    return { runId };
  }

  status(headers: IncomingMessage["headers"], organizationId: string, runId: string) {
    return this.access.within(headers, organizationId, "owner_read", async (tx) => {
      const [run] = await runRows(tx).where(and(eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.id, runId)));
      if (!run) throw new NotFoundException("Collection run not found");
      return { runId: run.id, invoiceId: run.invoiceId, draftId: run.draftId, status: run.status };
    });
  }

  list(headers: IncomingMessage["headers"], orgId: string, limit: number, after?: string, invoiceId?: string) {
    return this.access.within(headers, orgId, "owner_read", async (tx) => {
      const rows = await runRows(tx).where(and(eq(collectionRuns.organizationId, orgId),
        after ? gt(collectionRuns.id, after) : undefined, invoiceId ? eq(collectionRuns.invoiceId, invoiceId) : undefined))
        .orderBy(asc(collectionRuns.id)).limit(limit + 1);
      return page(rows, limit);
    });
  }

  history(headers: IncomingMessage["headers"], orgId: string, runId: string, limit: number, after?: string) {
    return this.access.within(headers, orgId, "owner_read", async (tx) => {
      const [run] = await runRows(tx).where(and(eq(collectionRuns.organizationId, orgId), eq(collectionRuns.id, runId)));
      if (!run) throw new NotFoundException("Collection run not found");
      const rows = await tx.select({ id: auditEvents.id, actorId: auditEvents.actorId, action: auditEvents.action,
        createdAt: auditEvents.createdAt, metadata: auditEvents.metadata }).from(auditEvents).where(and(
        eq(auditEvents.organizationId, orgId), sql`${auditEvents.action} like 'collections.%'`,
        sql`${auditEvents.resourceId} in (${runId}, ${run.draftId ?? runId})`, after ? gt(auditEvents.id, after) : undefined,
      )).orderBy(asc(auditEvents.id)).limit(limit + 1);
      return page(rows, limit);
    });
  }

  async withRun<T>(authorization: string | undefined,
    operation: (tx: Parameters<typeof requireMembership>[0], run: typeof collectionRuns.$inferSelect) => Promise<T>) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "")?.[1];
    if (!token) throw new UnauthorizedException("Invalid run capability");
    return this.db.transaction(async (tx) => {
      const [run] = await tx.select().from(collectionRuns).where(and(
        eq(collectionRuns.capabilityHash, capabilityHash(token)),
        sql`${collectionRuns.finishedAt} is null and ${collectionRuns.expiresAt} > clock_timestamp()`,
      )).for("update");
      if (!run) throw new UnauthorizedException("Invalid run capability");
      await requireMembership(tx, run.organizationId, run.actorId, "write");
      return operation(tx, run);
    });
  }

  async call(authorization: string | undefined, tool: string, args: unknown) {
    const result = await this.withRun(authorization, async (tx, run) => {
      try { return { value: await this.executeTool(tx, run, tool, args) }; }
      catch (error) {
        if (!(error instanceof BadRequestException || error instanceof ConflictException)) throw error;
        await recordEvent(tx, { organizationId: run.organizationId, actorId: run.actorId, resourceId: run.id,
          action: "collections.tool_rejected", metadata: {
            tool: tool === "get_receivables_context" || tool === "save_reminder_draft" ? tool : "unknown",
            reason: error instanceof BadRequestException ? "invalid_arguments" : "draft_conflict",
          } });
        return { error };
      }
    });
    if (result.error) throw result.error;
    return result.value;
  }

  private async executeTool(tx: Transaction, run: typeof collectionRuns.$inferSelect, tool: string, args: unknown) {
    const { organizationId, invoiceId, actorId } = run;
    const input = object(args, tool === "save_reminder_draft" ? ["subject", "body"] : []);
    const invoice = await findInvoice(tx, organizationId, invoiceId, true);
    const [customer] = await tx.select({ name: customers.name, email: customers.email,
      archivedAt: customers.archivedAt, preference: customers.collectionPreference }).from(customers)
      .where(and(eq(customers.organizationId, organizationId), eq(customers.id, invoice.customerId))).for("share");
    const [activeDispute] = await tx.select({ id: disputes.id }).from(disputes).where(and(
      eq(disputes.organizationId, organizationId), eq(disputes.invoiceId, invoiceId),
      sql`${disputes.status} in ('open', 'in_review')`,
    )).limit(1);
    const eligibility = invoice.status !== "issued" ? "unissued" : invoice.balancePaise === 0n ? "paid" :
      activeDispute ? "disputed" : customer.archivedAt || customer.preference === "paused" ? "collections_paused" :
      customer.email ? "eligible" : "missing_recipient";

    if (tool === "get_receivables_context") {
      await recordEvent(tx, { organizationId, actorId, action: "collections.context_read", resourceId: run.id,
        metadata: { invoiceId, eligibility } });
      return { invoiceNumber: invoice.number, customerName: customer.name, dueDate: invoice.dueDate,
        balancePaise: invoice.balancePaise.toString(), eligibility };
    }

    if (tool !== "save_reminder_draft") throw new BadRequestException("Unknown tool");
    const { subject, body } = reminderContent(input);
    const [existing] = await tx.select().from(reminderDrafts).where(and(
      eq(reminderDrafts.organizationId, organizationId), eq(reminderDrafts.runId, run.id),
    ));
    if (existing) {
      const [initial] = existing.revision === 1 ? [existing] : await tx.select().from(reminderDraftHistory)
        .where(and(eq(reminderDraftHistory.organizationId, organizationId), eq(reminderDraftHistory.draftId, existing.id),
          eq(reminderDraftHistory.revision, 1)));
      if (!initial || initial.subject !== subject || initial.body !== body) {
        throw new ConflictException("Run already has a different draft");
      }
      await recordEvent(tx, { organizationId, actorId, action: "collections.draft_replayed", resourceId: run.id,
        metadata: { draftId: existing.id } });
      return { draftId: existing.id, revision: 1 };
    }
    if (eligibility !== "eligible" || !customer.email) throw new ConflictException("Invoice is ineligible for drafting");
    const recipient = parseCustomerInput({ email: customer.email }, "update").email!;
    const [draft] = await tx.insert(reminderDrafts).values({ organizationId, runId: run.id, recipient, subject, body })
      .returning({ draftId: reminderDrafts.id, revision: reminderDrafts.revision });
    await recordEvent(tx, { organizationId, actorId, action: "collections.draft_saved", resourceId: draft.draftId,
      metadata: { invoiceId, runId: run.id } });
    return draft;
  }
}
