import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, ConflictException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { auditEvents } from "@payflow/db/schema";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import type { Period } from "./overview-input.js";
import { invoiceFacts } from "./overview-queries.js";
import { overviewKpis } from "./overview-summary.js";

type Metrics = ReturnType<typeof overviewKpis>["metrics"];
type Topic = "overdue" | "disputed" | "due-soon" | "high-risk" | "efficiency";
type Signal = { topic: Topic; value: string; unit: "paise" | "customers" | "basis points" };
type Suggestion = { topic: Topic; summary: string };
const auditPrefix = "analytics.insights";

function evidence(metrics: Metrics): Signal[] {
  const candidates: Signal[] = [
    { topic: "overdue", value: metrics.overdue.amountPaise, unit: "paise" },
    { topic: "disputed", value: metrics.disputed.amountPaise, unit: "paise" },
    { topic: "due-soon", value: metrics.dueSoon.amountPaise, unit: "paise" },
    { topic: "high-risk", value: String(metrics.highRisk), unit: "customers" },
  ];
  const available = candidates.filter(({ value }) => BigInt(value) > 0n);
  if (metrics.efficiencyBps !== null && metrics.efficiencyBps < 10_000) {
    available.push({ topic: "efficiency", value: String(metrics.efficiencyBps), unit: "basis points" });
  }
  return available;
}

function digest(period: Period, signals: Signal[]) {
  return createHash("sha256").update(JSON.stringify(["receivables-insights-v1", period.from, period.to, signals])).digest("hex");
}

export function validateSuggestions(value: unknown, signals: Signal[]): Suggestion[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return null;
  const topics = new Set(signals.map(({ topic }) => topic));
  const result: Suggestion[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || !topics.delete(item.topic) ||
      typeof item.summary !== "string" || /[\p{Nd}\r\n\u0000\u2028\u2029₹$€£]/u.test(item.summary)) return null;
    const summary = item.summary.trim();
    if (summary.length < 12 || summary.length > 240) return null;
    result.push({ topic: item.topic, summary });
  }
  return result;
}

export function insightsEnabled() {
  return (process.env.OVERVIEW_INSIGHTS_SECRET?.length ?? 0) >= 32;
}

async function storedInsights(tx: Transaction, org: string, signature: string, signals: Signal[]) {
  const [event] = await tx.select({ metadata: auditEvents.metadata, createdAt: auditEvents.createdAt }).from(auditEvents)
    .where(and(eq(auditEvents.organizationId, org), eq(auditEvents.action, `${auditPrefix}.completed`),
      sql`${auditEvents.metadata}->>'signature' = ${signature}`))
    .orderBy(sql`${auditEvents.createdAt} desc`).limit(1);
  if (!event) return null;
  const suggestions = validateSuggestions(JSON.parse(event.metadata.suggestions), signals);
  return suggestions ? { suggestions, generatedAt: event.createdAt } : null;
}

export async function overviewInsights(tx: Transaction, org: string, period: Period, metrics: Metrics) {
  const signals = evidence(metrics);
  const report = signals.length ? await storedInsights(tx, org, digest(period, signals), signals) : null;
  return { enabled: insightsEnabled(), hasSignals: signals.length > 0, report };
}

export class OverviewInsightService {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;

  constructor(identity: Identity, private readonly fetchInsights: typeof fetch = fetch) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  private start(headers: IncomingMessage["headers"], org: string, period: Period) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`overview-insights:${org}`}, 0))`);
      const facts = await invoiceFacts(tx, org, period.to, period.to);
      const signals = evidence(overviewKpis(facts, period, 0n).metrics);
      if (!signals.length) throw new ConflictException("No qualifying receivables signals for this period");
      const signature = digest(period, signals);
      const cached = await storedInsights(tx, org, signature, signals);
      if (cached) return { cached } as const;
      if (!insightsEnabled()) throw new ServiceUnavailableException("Financial insights are unavailable");
      const [recent] = await tx.select({ id: auditEvents.id }).from(auditEvents)
        .where(and(eq(auditEvents.organizationId, org), eq(auditEvents.action, `${auditPrefix}.started`),
          sql`${auditEvents.createdAt} > clock_timestamp() - interval '60 seconds'`)).limit(1);
      if (recent) throw new HttpException("Wait a minute before requesting another insight", 429);
      const runId = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: runId, action: `${auditPrefix}.started`,
        metadata: { ...period, signature } });
      return { runId, signature, signals, actor } as const;
    });
  }

  private async request(signals: Signal[]): Promise<Suggestion[] | null> {
    try {
      const endpoint = new URL("/internal/analytics/insights", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
      const response = await this.fetchInsights(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { Authorization: `Bearer ${process.env.OVERVIEW_INSIGHTS_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify({ signals }),
      });
      return response.ok ? validateSuggestions((await response.json())?.suggestions, signals) : null;
    } catch {
      return null;
    }
  }

  async generate(headers: IncomingMessage["headers"], org: string, period: Period) {
    const started = await this.start(headers, org, period);
    if ("cached" in started) return started.cached;
    const suggestions = await this.request(started.signals);
    await this.db.transaction((tx) => recordEvent(tx, {
      organizationId: org, actorId: started.actor, resourceId: started.runId,
      action: `${auditPrefix}.${suggestions ? "completed" : "failed"}`,
      metadata: { ...period, signature: started.signature,
        ...(suggestions ? { suggestions: JSON.stringify(suggestions) } : {}) },
    }));
    // Record the outcome even if the original actor was revoked while the provider was running.
    return this.access.within(headers, org, "owner_read", async () => {
      if (!suggestions) throw new BadGatewayException("Financial insight generation failed");
      return { suggestions, generatedAt: new Date() };
    });
  }
}
