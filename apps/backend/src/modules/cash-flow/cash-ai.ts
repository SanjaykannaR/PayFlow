import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { drizzle, sql } from "@payflow/db/queries";
import { dateInIndia } from "../action-center/action-policy.js";
import { daysBetween } from "../analytics/receivables-summary.js";
import { insightsEnabled } from "../analytics/overview-insights.js";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { cashProjection } from "./cash-data.js";
import type { Horizon } from "./cash-input.js";

const explanations = {
  timing_gap: "Available cash starts below zero or falls below zero in the forecast. Review the timing of collections and obligations around the gap.",
  expense_pressure: "Planned expenses exceed projected receipts over this period. Review the largest expense categories and their payment dates.",
  collection_assumptions: "Closing cash depends on how much invoice value arrives and when. Compare the scenarios before committing funds.",
  disputes_excluded: "The forecast excludes balances with active disputes. Review dispute progress before expecting those receipts.",
  missing_balance: "A confirmed cash balance is needed to estimate closing cash and identify shortages.",
  projected_buffer: "The expected case stays at or above zero. Compare its lowest balance with the conservative case before relying on this buffer.",
};
type Topic = keyof typeof explanations;
type Signal = { days: Horizon; topics: Topic[]; openingPaise: string | null; incomingPaise: string; outgoingPaise: string;
  minimumPaise: string | null; candidates: { slot: number; daysOverdue: number; balancePaise: string; hasExpectedDate: boolean }[] };
type Choices = { topics: Topic[]; priorities: number[] };

export function validateCashChoices(value: unknown, signals: Signal): Choices | null {
  if (typeof value !== "object" || !value) return null;
  const { topics, priorities } = value as Partial<Choices>;
  if (!Array.isArray(topics) || topics.length < 1 || topics.length > 3 || new Set(topics).size !== topics.length ||
    topics.some((topic) => !signals.topics.includes(topic)) || !Array.isArray(priorities) || priorities.length > 3 ||
    (signals.candidates.length > 0 && !priorities.length) || new Set(priorities).size !== priorities.length ||
    priorities.some((slot) => !signals.candidates.some((candidate) => candidate.slot === slot))) return null;
  return { topics, priorities };
}

function cashSignals(report: Awaited<ReturnType<typeof cashProjection>>, days: Horizon): Signal {
  const selected = report.scenarios.expected;
  const topics: Topic[] = ["collection_assumptions"];
  if (report.openingPaise === null) topics.push("missing_balance");
  else topics.push(BigInt(selected.shortagePaise ?? "0") > 0n ? "timing_gap" : "projected_buffer");
  if (BigInt(selected.outgoingPaise) > BigInt(selected.incomingPaise)) topics.push("expense_pressure");
  if (report.disputedCount) topics.push("disputes_excluded");
  return { days, topics, openingPaise: report.openingPaise, incomingPaise: selected.incomingPaise, outgoingPaise: selected.outgoingPaise,
    minimumPaise: selected.minimumPaise, candidates: report.priorities.map((invoice, slot) =>
      ({ slot, daysOverdue: daysBetween(invoice.dueOn, report.asOf), balancePaise: invoice.balancePaise, hasExpectedDate: !!invoice.expectedOn })) };
}

export class CashAi {
  private readonly db: ReturnType<typeof drizzle>;
  private readonly access: TenantAccess;
  constructor(identity: Identity, private readonly request: typeof fetch = fetch) {
    this.db = drizzle(identity.pool);
    this.access = new TenantAccess(identity);
  }

  async explain(headers: IncomingMessage["headers"], org: string, days: Horizon) {
    const start = await this.access.within(headers, org, "write", async (tx, actor) => {
      if (!insightsEnabled()) throw new ServiceUnavailableException("Cash Flow AI is unavailable");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"cash-explain:" + org},0))`);
      const { rows } = await tx.execute(sql`select 1 from payflow.audit_events where organization_id=${org}
        and action='cash.explanation_started' and created_at>clock_timestamp()-interval '60 seconds' limit 1`);
      if (rows.length) throw new HttpException("Wait a minute before requesting another explanation", 429);
      const runId = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: runId, action: "cash.explanation_started",
        metadata: { days: String(days) } });
      return { runId, actor };
    });
    let choices: Choices | null = null;
    let report: Awaited<ReturnType<typeof cashProjection>> | undefined;
    let signature: string | undefined;
    try {
      report = await this.access.within(headers, org, "owner_read", (tx) => cashProjection(tx, org, dateInIndia(), days),
        { isolationLevel: "repeatable read" });
      const signals = cashSignals(report, days);
      signature = createHash("sha256").update(JSON.stringify([report.asOf, signals, report.priorities.map(({ id }) => id)])).digest("hex");
      const endpoint = new URL("/internal/analytics/cash-flow", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
      const response = await this.request(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { Authorization: `Bearer ${process.env.OVERVIEW_INSIGHTS_SECRET}`, "Content-Type": "application/json" },
        body: JSON.stringify(signals) });
      if (response.ok) choices = validateCashChoices(await response.json(), signals);
    } catch {
      // The audit trail records the outcome without recording provider payloads or errors.
    }
    await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: start.actor, resourceId: start.runId,
      action: choices ? "cash.explanation_completed" : "cash.explanation_failed",
      metadata: { ...(signature ? { signature } : {}), ...(choices ? { topics: choices.topics.join(",") } : {}) } }));
    return this.access.within(headers, org, "owner_read", async () => {
      if (!choices || !report) throw new BadGatewayException("Cash Flow explanation could not be generated");
      const ranked = report.priorities;
      return { asOf: report.asOf, days, explanations: choices.topics.map((topic) => explanations[topic]),
        priorities: choices.priorities.map((slot) => ranked[slot]) };
    });
  }
}
