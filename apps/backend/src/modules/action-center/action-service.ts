import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { and, eq, sql } from "@payflow/db/queries";
import { actionCashPlans, actionHistory, actionNotifications, actionTasks } from "@payflow/db/schema";
import { daysBetween } from "../analytics/receivables-summary.js";
import { hasConfirmedCash } from "../cash-flow/cash-data.js";
import { TenantAccess, requireMembership, type Identity } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { cashPosition } from "./action-facts.js";
import { dateInIndia, restricted, type actionChange, type actionFilters, type cashPlanInput } from "./action-policy.js";
import { refreshActions } from "./action-projector.js";
import { adviceFor, canOperate, findTask, managerAccess, requireOperator, taskDirectory, taskScope, team, visible } from "./action-queries.js";

type Headers = IncomingMessage["headers"];

export class ActionService {
  private readonly access: TenantAccess;

  constructor(identity: Identity) { this.access = new TenantAccess(identity); }

  list(headers: Headers, org: string, filters: ReturnType<typeof actionFilters>) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      const today = dateInIndia();
      await refreshActions(tx, org, today);
      const manager = await managerAccess(tx, org, actor);
      return { ...await taskDirectory(tx, org, manager, actor, today, filters), today, viewer: actor, canManage: manager,
        members: manager ? await team(tx, org) : [] };
    });
  }

  count(headers: Headers, org: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      await refreshActions(tx, org);
      const manager = await managerAccess(tx, org, actor);
      const { rows: [count] } = await tx.execute<{ count: number }>(sql`select count(*)::int from payflow.action_tasks t
        where t.organization_id=${org} and t.status in ('open','in_progress') and ${visible(manager)}`);
      return count;
    });
  }

  get(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      await refreshActions(tx, org);
      const manager = await managerAccess(tx, org, actor);
      const task = await findTask(tx, org, id, manager);
      const history = (await tx.execute(sql`select h.id,h.action,h.version,h.episode,h.note,h.created_at as "createdAt",
        h.actor_id as "actorId",u.name as actor,h.assignee,assigned.name as "assignedName"
        from payflow.action_history h left join payflow."user" u on u.id=h.actor_id
        left join payflow."user" assigned on assigned.id=h.assignee
        where h.organization_id=${org} and h.task_id=${id}
        order by h.created_at desc,h.id desc limit 50`)).rows;
      const { conditionKey: _, recommendation: _code, ...fields } = task;
      const members = manager ? (await team(tx, org)).filter((user) => !restricted.has(task.category) || user.manager) : [];
      return { ...fields, ...adviceFor(task), history, members, viewer: actor, canManage: manager,
        canOperate: canOperate(task, actor, manager), today: dateInIndia() };
    });
  }

  change(headers: Headers, org: string, id: string, key: string, input: ReturnType<typeof actionChange>) {
    return this.access.within(headers, org, "member_write", async (tx, actor) => {
      await refreshActions(tx, org);
      const manager = await managerAccess(tx, org, actor);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"action-task:" + org + ":" + key},0))`);
      const task = await findTask(tx, org, id, manager, true);
      const hash = createHash("sha256").update(JSON.stringify([id, input])).digest("hex");
      const [prior] = await tx.select().from(actionHistory).where(and(eq(actionHistory.organizationId, org),
        eq(actionHistory.operationKey, key)));
      if (prior) {
        if (prior.actorId !== actor || prior.requestHash !== hash) throw new ConflictException("Idempotency key payload differs");
        return { id, status: task.status, version: task.version };
      }
      if (task.version !== input.version || !task.conditionActive || !["open", "in_progress", "snoozed"].includes(task.status)) {
        throw new ConflictException("The task changed or is no longer actionable");
      }
      const { kind } = input;
      const values: Partial<typeof actionTasks.$inferInsert> = { version: task.version + 1 };
      let note: string | undefined;
      let event: string = kind;
      if (kind === "assign") {
        if (!manager && (input.assignee !== actor || task.assignee !== null)) throw new ForbiddenException("Only a manager can reassign tasks");
        await requireMembership(tx, org, input.assignee, restricted.has(task.category) ? "write" : "read");
        if (task.assignee === input.assignee) throw new ConflictException("The task is already assigned to this person");
        values.assignee = input.assignee;
        event = task.assignee ? "reassigned" : "assigned";
        await tx.insert(actionNotifications).values({ organizationId: org, taskId: id, recipient: input.assignee, kind: event });
      } else {
        requireOperator(task, actor, manager);
        values.snoozedUntil = null;
        if (kind === "snooze") {
          const days = daysBetween(dateInIndia(), input.until);
          if (days < 1 || days > 30) throw new BadRequestException("Choose a snooze date within the next 30 days");
          values.status = "snoozed";
          values.snoozedUntil = new Date(input.until + "T00:00:00+05:30");
          note = input.until;
        } else if (kind === "start") {
          if (task.status === "in_progress") throw new ConflictException("This task is already in progress");
          values.status = "in_progress";
        } else if (kind === "complete") values.status = "completed";
        else if (kind === "dismiss") {
          values.status = "dismissed";
          note = input.reason;
        }
      }
      const [updated] = await tx.update(actionTasks).set({ ...values, updatedAt: sql`clock_timestamp()` })
        .where(taskScope(org, id)).returning();
      await tx.insert(actionHistory).values({ organizationId: org, taskId: id, actorId: actor, action: event,
        version: updated.version, episode: updated.episode, assignee: updated.assignee, note, operationKey: key, requestHash: hash });
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: id, action: "action_center." + event,
        metadata: { version: String(updated.version), status: updated.status } });
      return { id, status: updated.status, version: updated.version };
    });
  }

  notifications(headers: Headers, org: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      await refreshActions(tx, org);
      const manager = await managerAccess(tx, org, actor);
      const { rows } = await tx.execute(sql`select n.id,n.task_id as "taskId",t.title,n.kind,n.created_at as "createdAt",n.read_at as "readAt"
        from payflow.action_notifications n join payflow.action_tasks t on t.organization_id=n.organization_id and t.id=n.task_id
        where n.organization_id=${org} and n.recipient=${actor} and ${visible(manager)}
        order by n.created_at desc,n.id desc limit 30`);
      const { rows: [{ unread }] } = await tx.execute<{ unread: number }>(sql`select count(*)::int as unread
        from payflow.action_notifications n join payflow.action_tasks t on t.organization_id=n.organization_id and t.id=n.task_id
        where n.organization_id=${org} and n.recipient=${actor} and n.read_at is null and ${visible(manager)}`);
      return { items: rows, unread };
    });
  }

  readNotification(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "member_write", async (tx, actor) => {
      const manager = await managerAccess(tx, org, actor);
      const [notification] = await tx.update(actionNotifications).set({ readAt: sql`coalesce(${actionNotifications.readAt},clock_timestamp())` })
        .where(and(eq(actionNotifications.organizationId, org), eq(actionNotifications.id, id), eq(actionNotifications.recipient, actor),
          sql`exists(select 1 from payflow.action_tasks t where t.organization_id=${org}
            and t.id=${actionNotifications.taskId} and ${visible(manager)})`)).returning({ id: actionNotifications.id });
      if (!notification) throw new NotFoundException("Notification not found");
      return notification;
    });
  }

  cash(headers: Headers, org: string) {
    return this.access.within(headers, org, "owner_read", async (tx) =>
      await hasConfirmedCash(tx, org) ? { source: "cash_flow" } : cashPosition(tx, org, dateInIndia()));
  }

  saveCash(headers: Headers, org: string, plan: ReturnType<typeof cashPlanInput>) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      if (await hasConfirmedCash(tx, org)) throw new ConflictException("Manage the active cash plan in Cash Flow");
      const values = { actorId: actor, cashPaise: BigInt(plan.cashPaise), outflowsPaise: BigInt(plan.outflowsPaise),
        updatedAt: sql`clock_timestamp()` };
      await tx.insert(actionCashPlans).values({ organizationId: org, ...values })
        .onConflictDoUpdate({ target: actionCashPlans.organizationId, set: values });
      await recordEvent(tx, { organizationId: org, actorId: actor, resourceId: org, action: "action_center.cash_plan_saved", metadata: {} });
      return cashPosition(tx, org, dateInIndia());
    });
  }
}
