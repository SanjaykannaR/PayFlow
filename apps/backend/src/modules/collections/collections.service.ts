import type { IncomingMessage } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { BadRequestException, ConflictException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { and, asc, drizzle, eq, gt, sql } from "@payflow/db/queries";
import { auditEvents, collectionRuns, reminderDraftHistory, reminderDrafts, organizationPreferences } from "@payflow/db/schema";
import { parseCustomerInput } from "../customers/customer-input.js";
import { requireMembership, TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { identifier, object, page } from "../receivables/input.js";
import { daysBetween } from "../analytics/receivables-summary.js";
import { assignedContext, collectionPromises, collectionRisk, collectionTone, communicationHistory, draftPlan, hasRecentDraft,
  managedTools, preventDuplicateDraft, recoverDraftApproval, renderReminder, requestDisputeReview, requestDraftApproval, todayUtc, type Language } from "./collection-policy.js";
import { reminderContent } from "./reminder-input.js";

function capabilityHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function runRows(tx: Transaction) {
  return tx.select({ id: collectionRuns.id, invoiceId: collectionRuns.invoiceId, draftId: reminderDrafts.id,
    createdAt: collectionRuns.createdAt, language: collectionRuns.language, source: collectionRuns.source, outcome: collectionRuns.outcome,
    promptTokens: collectionRuns.promptTokens, completionTokens: collectionRuns.completionTokens,
    status: sql<"drafted" | "failed" | "running" | "review">`case
      when ${reminderDrafts.id} is not null then 'drafted'
      when ${collectionRuns.outcome} = 'dispute_review' then 'review'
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

  startRun(headers: IncomingMessage["headers"], org: string, invoice: string, idempotencyKey?: string,
    language: Language | undefined = undefined, source: "legacy" | "manual" = "legacy") {
    const organizationId = identifier(org, "organizationId");
    const invoiceId = identifier(invoice, "invoiceId");
    return this.access.within(headers, organizationId, "write", async (tx, actorId) => {
      const [settings]=await tx.select({preferences:organizationPreferences.preferences}).from(organizationPreferences).where(eq(organizationPreferences.organizationId,organizationId));
      return this.reserveRun(tx, organizationId, invoiceId, actorId, language??settings?.preferences.collectionLanguage??"en", source, idempotencyKey);
    });
  }

  async reserveRun(tx: Transaction, organizationId: string, invoiceId: string, actorId: string, language: Language,
    source: "legacy" | "manual" | "scheduled", idempotencyKey?: string, workflowTone?: "auto" | "formal") {
    const [organizationSettings]=await tx.select({preferences:organizationPreferences.preferences}).from(organizationPreferences)
      .where(eq(organizationPreferences.organizationId,organizationId));
    if(organizationSettings?.preferences.aiEnabled===false)throw new ConflictException("AI collection is disabled by organization settings");
    await findInvoice(tx, organizationId, invoiceId);
    const capability = randomBytes(32).toString("base64url");
    const [run] = await tx.insert(collectionRuns).values({ organizationId, invoiceId, actorId, source, language,
      idempotencyKey, workflowTone, capabilityHash: capabilityHash(capability), expiresAt: sql`clock_timestamp() + interval '5 minutes'` })
      .onConflictDoNothing({ target: [collectionRuns.organizationId, collectionRuns.idempotencyKey] })
      .returning({ id: collectionRuns.id });
    if (!run) {
      const [previous] = await tx.select().from(collectionRuns).where(and(
        eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.idempotencyKey, idempotencyKey!),
      ));
      if (previous.invoiceId !== invoiceId || previous.actorId !== actorId || previous.language !== language) {
        throw new ConflictException("Idempotency key already belongs to a different submission");
      }
      return { runId: previous.id, capability: undefined };
    }
    await recordEvent(tx, { organizationId, actorId, action: "collections.run_started", resourceId: run.id,
      metadata: { invoiceId, source, language } });
    return { runId: run.id, capability };
  }

  async submit(headers: IncomingMessage["headers"], organizationId: string, invoiceId: string, key: string, language?: Language) {
    const { runId, capability } = await this.startRun(headers, organizationId, invoiceId, key, language, "manual");
    if (capability) await this.dispatch(organizationId, runId, capability);
    return { runId };
  }

  async dispatch(organizationId: string, runId: string, capability: string) {
    const endpoint = new URL("/internal/collections/draft", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
    let outcome = "upstream_error";
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    const tokens = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000_000 ? value : null;
    try {
      const response = await this.requestDraft(endpoint, { method: "POST", redirect: "error",
        headers: { Authorization: "Bearer " + capability }, signal: AbortSignal.timeout(90_000) });
      outcome = response.ok ? "upstream_completed" : response.status === 409 ? "ineligible" : "upstream_error";
      if (response.ok) {
        const payload = await response.json().catch(() => null);
        promptTokens = tokens(payload?.usage?.promptTokens);
        completionTokens = tokens(payload?.usage?.completionTokens);
      } else await response.body?.cancel();
    } catch {
      // The saved draft is authoritative if the provider response was interrupted.
    }

    return this.db.transaction(async (tx) => {
      const [run] = await tx.select().from(collectionRuns).where(and(eq(collectionRuns.organizationId, organizationId),
        eq(collectionRuns.id, runId))).for("update");
      const [draft] = await tx.select().from(reminderDrafts).where(and(eq(reminderDrafts.organizationId, organizationId),
        eq(reminderDrafts.runId, runId))).limit(1);
      const [review] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, organizationId),
        eq(auditEvents.resourceId, runId), eq(auditEvents.action, "collections.dispute_review_requested"))).limit(1);
      if (review) outcome = "dispute_review";
      if (run.finishedAt) return { status: draft ? "drafted" : "failed" } as const;
      if (draft && !run.workflowTone && !draft.approvalRequestedAt && !await recoverDraftApproval(tx, run, draft)) outcome = "approval_ineligible";
      await tx.update(collectionRuns).set({ finishedAt: sql`clock_timestamp()`, outcome, promptTokens, completionTokens })
        .where(and(eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.id, runId)));
      await recordEvent(tx, { organizationId, actorId: run.actorId, resourceId: runId, action: "collections.run_finished",
        metadata: { status: draft ? "drafted" : review ? "review" : "failed", outcome,
          ...(promptTokens === null ? {} : { promptTokens: String(promptTokens) }),
          ...(completionTokens === null ? {} : { completionTokens: String(completionTokens) }) } });
      return { status: draft ? "drafted" : review || outcome === "ineligible" ? "review" : "failed" } as const;
    });
  }

  status(headers: IncomingMessage["headers"], organizationId: string, runId: string) {
    return this.access.within(headers, organizationId, "owner_read", async (tx) => {
      const [run] = await runRows(tx).where(and(eq(collectionRuns.organizationId, organizationId), eq(collectionRuns.id, runId)));
      if (!run) throw new NotFoundException("Collection run not found");
      return { runId: run.id, invoiceId: run.invoiceId, draftId: run.draftId, status: run.status, outcome: run.outcome,
          source: run.source, language: run.language, createdAt: run.createdAt,
          promptTokens: run.promptTokens, completionTokens: run.completionTokens };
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
      await requireMembership(tx, run.organizationId, run.actorId, "write", false, "agents");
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
            tool: managedTools.some((name) => name === tool) || ["get_receivables_context", "save_reminder_draft"].includes(tool) ? tool : "unknown",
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
    const legacy = run.source === "legacy";
    if (!managedTools.some((name) => name === tool) && !(legacy && ["get_receivables_context", "save_reminder_draft"].includes(tool))) {
      throw new BadRequestException("Unknown tool");
    }
    if (tool !== "save_reminder_draft" && tool !== "create_reminder_draft") object(args, []);
    // Approval and editor paths lock the draft before taking the invoice lock.
    const [approvalDraft] = tool === "create_approval_request" ? await tx.select().from(reminderDrafts)
      .where(and(eq(reminderDrafts.organizationId, organizationId), eq(reminderDrafts.runId, run.id))).for("update") : [];
    const { invoice, customer, eligibility } = await assignedContext(tx, run);
    const today = todayUtc();
    const dueIn = daysBetween(today, invoice.dueDate);
    const base = { invoiceNumber: invoice.number, customerName: customer.name, dueDate: invoice.dueDate,
      balancePaise: String(invoice.balancePaise), eligibility };
    const evidence = () => collectionRisk(tx, organizationId, invoice.customerId, today);
    const promises = () => collectionPromises(tx, organizationId, invoice.customerId, today);
    const priorDraft = async () => {
      const [draft] = await tx.select().from(reminderDrafts).where(and(eq(reminderDrafts.organizationId, organizationId), eq(reminderDrafts.runId, run.id)));
      return draft;
    };
    await recordEvent(tx, { organizationId, actorId, action: "collections.tool_called", resourceId: run.id,
      metadata: { tool, invoiceId } });

    switch (tool) {
      case "get_receivables_context":
        await recordEvent(tx, { organizationId, actorId, action: "collections.context_read", resourceId: run.id,
          metadata: { invoiceId, eligibility } });
        return base;
      case "get_overdue_invoices":
        return { items: invoice.status === "issued" && invoice.balancePaise > 0n && dueIn < 0
          ? [{ invoiceNumber: invoice.number, daysOverdue: -dueIn, eligibility }] : [] };
      case "get_invoice_details": {
        if (eligibility !== "eligible") return { ...base, language: run.language, tone: null, duplicate: false };
        const history = await evidence();
        return { ...base, language: run.language, tone: run.workflowTone === "formal" ? "formal" : collectionTone(dueIn, history.behavior), dueIn,
          duplicate: await hasRecentDraft(tx, run, customer.email!, invoice.balancePaise) };
      }
      case "get_customer_payment_history": {
        const { behavior } = await evidence();
        return { settled: behavior.settled, late: behavior.late };
      }
      case "get_customer_risk_assessment": {
        const { version, result } = await evidence();
        await recordEvent(tx, { organizationId, actorId, action: "collections.risk_read", resourceId: run.id,
          metadata: { version, category: result.category } });
        return { version, score: result.score, category: result.category, minimum: result.minimum, maximum: result.maximum };
      }
      case "get_communication_history": return communicationHistory(tx, organizationId, invoice.customerId);
      case "get_payment_promises": return promises();
      case "create_approval_request": {
        if (run.workflowTone) {
          if (!approvalDraft) throw new ConflictException("An eligible current draft is required");
          return { draftId: approvalDraft.id, revision: approvalDraft.revision, state: "workflow_managed" };
        }
        if (eligibility === "disputed") return requestDisputeReview(tx, run);
        const draft = approvalDraft;
        if (!draft || eligibility !== "eligible" || draft.balanceAtDraft !== invoice.balancePaise || draft.recipient !== customer.email) {
          throw new ConflictException("An eligible current draft is required");
        }
        return requestDraftApproval(tx, run, draft);
      }
      case "create_reminder_draft": {
        if (eligibility !== "eligible" || !customer.email) throw new ConflictException("Invoice is ineligible for drafting");
        const history = await evidence();
        const plan = draftPlan(args, run.workflowTone === "formal" ? "formal" : collectionTone(dueIn, history.behavior));
        const rendered = renderReminder(run.language, plan, customer.name, invoice, today, (await promises()).nextOn);
        const existing = await priorDraft();
        if (existing) {
          if (existing.subject !== rendered.subject || existing.body !== rendered.body || existing.recommendedOn !== rendered.recommendedOn ||
            existing.balanceAtDraft !== invoice.balancePaise) throw new ConflictException("Run already has a different draft");
          return { draftId: existing.id, revision: existing.revision, recommendedOn: existing.recommendedOn };
        }
        const recipient = parseCustomerInput({ email: customer.email }, "update").email!;
        await preventDuplicateDraft(tx, run, recipient, invoice.balancePaise);
        const [draft] = await tx.insert(reminderDrafts).values({ organizationId, runId: run.id, recipient, ...rendered, tone: plan.tone,
          balanceAtDraft: invoice.balancePaise }).returning({ draftId: reminderDrafts.id, revision: reminderDrafts.revision,
          recommendedOn: reminderDrafts.recommendedOn });
        await recordEvent(tx, { organizationId, actorId, action: "collections.draft_saved", resourceId: draft.draftId,
          metadata: { invoiceId, runId: run.id, language: run.language, tone: plan.tone, recommendedOn: rendered.recommendedOn } });
        return draft;
      }
      default: {
        const { subject, body } = reminderContent(object(args, ["subject", "body"]));
        const existing = await priorDraft();
        if (existing) {
          const [initial] = existing.revision === 1 ? [existing] : await tx.select().from(reminderDraftHistory)
            .where(and(eq(reminderDraftHistory.organizationId, organizationId), eq(reminderDraftHistory.draftId, existing.id),
              eq(reminderDraftHistory.revision, 1)));
          if (!initial || initial.subject !== subject || initial.body !== body) {
            throw new ConflictException("Run already has a different draft");
          }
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
  }
}
