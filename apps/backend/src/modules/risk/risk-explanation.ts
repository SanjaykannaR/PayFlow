import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, ConflictException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { auditEvents, riskAssessments, riskSchedules, type RiskFactor, type RiskResult } from "@payflow/db/schema";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { assessmentScope, scheduleScope, type Assessment } from "./risk-assessment.js";

const advice = {
  verify_history: "Verify payment history and agreed terms before increasing collection priority.",
  review_terms: "Review payment terms and agree on a clear payment date before extending further credit.",
  review_aging: "Prioritize the oldest open invoices for finance review and prepare a reminder for approval.",
  confirm_documents: "Confirm the billing contact received the invoice and ask whether any documents are missing.",
  reconcile_balance: "Reconcile receipts and credits and prepare an updated outstanding statement for review.",
  agree_plan: "Review whether a payment plan is suitable for the outstanding balance.",
  confirm_promise: "Review the missed commitment and request a revised payment date for approval.",
  route_dispute: "Route the disputed invoice to its case owner and resolve the blocker before requesting payment.",
  monitor: "Monitor due dates and reassess after a new payment, missed promise, or dispute.",
} as const;
type Action = keyof typeof advice;
type Signal = { factor: RiskFactor["id"]; level: "unavailable" | "present" | "elevated" | "clear"; actions: Action[] };
type Choice = { factor: Signal["factor"]; action: Action };
const options: Record<Signal["factor"], Action[]> = {
  late: ["review_terms"], overdue: ["review_aging", "confirm_documents"],
  unpaid: ["reconcile_balance", "agree_plan"], promises: ["confirm_promise"], disputes: ["route_dispute"],
};
const descriptions: Record<Signal["factor"], string> = {
  late: "Past late settlements contributed to the collection priority.",
  overdue: "Open overdue invoices increased the collection priority.",
  unpaid: "The unpaid share of issued value contributed to collection exposure.",
  promises: "Missed or late payment promises contributed to the collection priority.",
  disputes: "An unresolved dispute may require case review before collections.",
};

export function riskSignals(result: RiskResult): Signal[] {
  const signals: Signal[] = result.factors.flatMap((factor): Signal[] => {
    if (factor.normalizedBps === null) return [{ factor: factor.id, level: "unavailable", actions: ["verify_history"] }];
    if (!factor.normalizedBps) return [];
    return [{ factor: factor.id, level: factor.normalizedBps >= 5_000 ? "elevated" : "present", actions: options[factor.id] }];
  });
  return signals.length ? signals : [{ factor: "overdue", level: "clear", actions: ["monitor"] }];
}

export function validateRiskSelections(value: unknown, signals: Signal[]): Choice[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
  const allowed = new Map(signals.map((signal) => [signal.factor, signal.actions]));
  const choices: Choice[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Object.keys(row).length !== 2 || !allowed.get(row.factor)?.includes(row.action)) return null;
    choices.push({ factor: row.factor, action: row.action });
    allowed.delete(row.factor);
  }
  return choices;
}

function renderChoices(choices: Choice[], signals: Signal[]) {
  return choices.map(({ factor, action }) => ({
    factor, action: advice[action],
    explanation: signals.find((signal) => signal.factor === factor)?.level === "unavailable"
      ? "Payment history is unavailable, so the assessment displays a range."
      : action === "monitor" ? "The assessed records show no adverse factor." : descriptions[factor],
  }));
}

export function riskAdvice(result: RiskResult) {
  const signals = riskSignals(result);
  const priorities = [...signals].sort((a, b) => {
    const impact = (id: Signal["factor"]) => result.factors.find((factor) => factor.id === id)?.contributionHundredths ?? 0;
    return Number(b.factor === "disputes") - Number(a.factor === "disputes") || impact(b.factor) - impact(a.factor);
  });
  // Keep missing-history guidance alongside the strongest known signals.
  const unavailable = signals.find((signal) => signal.level === "unavailable");
  const selected = unavailable ? [unavailable, ...priorities.filter((signal) => signal !== unavailable).slice(0, 2)] : priorities.slice(0, 3);
  return renderChoices(selected.map((signal) => ({ factor: signal.factor, action: signal.actions[0] })), signals);
}

export const explanationEnabled = () => (process.env.RISK_INSIGHTS_SECRET?.length ?? 0) >= 32;

export async function cachedExplanation(tx: Transaction, org: string, assessment: Assessment) {
  const [event] = await tx.select({ metadata: auditEvents.metadata, createdAt: auditEvents.createdAt }).from(auditEvents)
    .where(and(eq(auditEvents.organizationId, org), eq(auditEvents.resourceId, assessment.id), eq(auditEvents.action, "risk.explanation_completed")))
    .orderBy(sql`${auditEvents.createdAt} desc`).limit(1);
  if (!event) return null;
  const signals = riskSignals(assessment.result);
  const choices = validateRiskSelections(JSON.parse(event.metadata.selections), signals);
  return choices ? { generatedAt: event.createdAt, suggestions: renderChoices(choices, signals) } : null;
}

export class RiskExplanationService {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  constructor(identity: Identity, private readonly request: typeof fetch = fetch) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  private async getCurrent(tx: Transaction, org: string, customer: string, id: string) {
    const [current] = await tx.select({ id: riskSchedules.latestAssessmentId }).from(riskSchedules).where(scheduleScope(org, customer));
    if (current?.id !== id) throw new ConflictException("Open the latest saved risk assessment before requesting an explanation");
    const [assessment] = await tx.select().from(riskAssessments).where(assessmentScope(org, customer, id));
    return assessment;
  }

  async generate(headers: IncomingMessage["headers"], org: string, customer: string, id: string) {
    const start = await this.access.within(headers, org, "write", async (tx, actorId) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"risk-explanation:" + org},0))`);
      const assessment = await this.getCurrent(tx, org, customer, id);
      const cached = await cachedExplanation(tx, org, assessment);
      if (cached) return { kind: "cached", cached } as const;
      if (!explanationEnabled()) throw new ServiceUnavailableException("Risk explanations are unavailable");
      const [recent] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, org),
        eq(auditEvents.action, "risk.explanation_started"), sql`${auditEvents.createdAt} > clock_timestamp() - interval '60 seconds'`)).limit(1);
      if (recent) throw new HttpException("Wait a minute before requesting another explanation", 429);
      const runId = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "risk.explanation_started", metadata: { runId } });
      return { kind: "new", actorId, runId, signals: riskSignals(assessment.result) } as const;
    });
    if (start.kind === "cached") return start.cached;
    let choices: Choice[] | null = null;
    try {
      const endpoint = new URL("/internal/risk/explanation", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
      const response = await this.request(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { Authorization: "Bearer " + process.env.RISK_INSIGHTS_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ signals: start.signals }),
      });
      if (response.ok) choices = validateRiskSelections((await response.json())?.selections, start.signals);
    } catch {
      // Provider failures are recorded without response contents or credentials.
    }
    await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: start.actorId, resourceId: id,
      action: choices ? "risk.explanation_completed" : "risk.explanation_failed",
      metadata: { runId: start.runId, ...(choices ? { selections: JSON.stringify(choices) } : {}) } }));
    return this.access.within(headers, org, "owner_read", async (tx) => {
      await this.getCurrent(tx, org, customer, id);
      if (!choices) throw new BadGatewayException("Risk explanation generation failed");
      return { generatedAt: new Date(), suggestions: renderChoices(choices, start.signals) };
    });
  }
}
