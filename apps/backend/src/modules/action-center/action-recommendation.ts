import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, ConflictException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { actionHistory, actionTasks, auditEvents } from "@payflow/db/schema";
import { TenantAccess, type Identity } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { operations } from "./action-policy.js";
import { refreshActions } from "./action-projector.js";
import { adviceFor, findTask, managerAccess, requireOperator, taskScope, type Task } from "./action-queries.js";

export function recommendationChoice(value: unknown) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1 || !("choice" in value)) return null;
  return value.choice === "option_1" || value.choice === "option_2" ? value.choice : null;
}

function active(task: Task) {
  if (!task.conditionActive || !["open", "in_progress", "snoozed"].includes(task.status)) {
    throw new ConflictException("The task is no longer actionable");
  }
}

export class ActionRecommendation {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;

  constructor(identity: Identity, private readonly fetcher: typeof fetch = fetch) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  async generate(headers: IncomingMessage["headers"], org: string, id: string) {
    const start = await this.access.within(headers, org, "member_write", async (tx, actor) => {
      await refreshActions(tx, org);
      const manager = await managerAccess(tx, org, actor);
      const task = await findTask(tx, org, id, manager);
      requireOperator(task, actor, manager);
      active(task);
      if (task.recommendation) return { cached: adviceFor(task).aiRecommendation } as const;
      const secret = process.env.RISK_INSIGHTS_SECRET;
      if (!secret || secret.length < 32) throw new ServiceUnavailableException("AI recommendations are unavailable");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"action-ai:" + org},0))`);
      const [recent] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, org),
        eq(auditEvents.action, "action_center.recommendation_started"),
        sql`${auditEvents.createdAt}>clock_timestamp()-interval '30 seconds'`)).limit(1);
      if (recent) throw new HttpException("Wait 30 seconds before requesting another recommendation", 429);
      const runId = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id,
        action: "action_center.recommendation_started", metadata: { runId, version: String(task.version) } });
      return { runId, actor, secret, version: task.version, signals: {
        category: task.category, priority: task.priority, reasons: task.reasons, options: operations[task.category],
      } } as const;
    });
    if ("cached" in start) return { recommendation: start.cached };
    let result: ReturnType<typeof recommendationChoice> = null;
    try {
      const endpoint = new URL("/internal/action-center/recommendation", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
      const response = await this.fetcher(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { Authorization: "Bearer " + start.secret, "Content-Type": "application/json" },
        body: JSON.stringify(start.signals),
      });
      if (response.ok) result = recommendationChoice(await response.json());
    } catch {
      // Audit outcomes without recording provider payloads or credentials.
    }
    if (!result) {
      await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: start.actor, resourceId: id,
        action: "action_center.recommendation_failed", metadata: { runId: start.runId } }));
      throw new BadGatewayException("AI recommendation failed. The task still includes rule-based guidance.");
    }
    try {
      return await this.access.within(headers, org, "member_write", async (tx, actor) => {
        await refreshActions(tx, org);
        const manager = await managerAccess(tx, org, actor);
        const task = await findTask(tx, org, id, manager, true);
        requireOperator(task, actor, manager);
        active(task);
        if (task.version !== start.version) throw new ConflictException("The task changed. Request a fresh recommendation.");
        const [updated] = await tx.update(actionTasks).set({ recommendation: result, recommendedAt: sql`clock_timestamp()`,
          version: task.version + 1, updatedAt: sql`clock_timestamp()` }).where(taskScope(org, id)).returning();
        await tx.insert(actionHistory).values({ organizationId: org, actorId: actor, taskId: id, action: "recommendation_saved",
          version: updated.version, episode: updated.episode, note: adviceFor(updated).aiRecommendation });
        await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id, action: "action_center.recommendation_completed",
          metadata: { runId: start.runId, version: String(updated.version) } });
        return { recommendation: adviceFor(updated).aiRecommendation };
      });
    } catch (error) {
      await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: start.actor, resourceId: id,
        action: "action_center.recommendation_discarded", metadata: { runId: start.runId } }));
      throw error;
    }
  }
}
