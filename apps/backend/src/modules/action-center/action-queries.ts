import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { and, eq, sql } from "@payflow/db/queries";
import { actionTasks, member } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { operations, priorityVersion, restricted, type actionFilters } from "./action-policy.js";

export type Task = typeof actionTasks.$inferSelect;
export const taskScope = (org: string, id: string) => and(eq(actionTasks.organizationId, org), eq(actionTasks.id, id));
const restrictedCategories = sql.join([...restricted].map((category) => sql`${category}`), sql`,`);
export const visible = (manager: boolean) => manager ? sql`true` : sql`t.category not in (${restrictedCategories})`;

export async function managerAccess(tx: Transaction, org: string, actor: string) {
  const [user] = await tx.select({ role: member.role, suspended: member.suspended }).from(member)
    .where(and(eq(member.organizationId, org), eq(member.userId, actor)));
  return !user?.suspended && !!user?.role.split(",").some((role) => role === "owner" || role === "admin" || role === "finance_manager");
}

export async function findTask(tx: Transaction, org: string, id: string, manager: boolean, lock = false) {
  const query = tx.select().from(actionTasks).where(taskScope(org, id));
  const [task] = lock ? await query.for("update") : await query;
  if (!task || (!manager && restricted.has(task.category))) throw new NotFoundException("Action task not found");
  return task;
}

export function canOperate(task: Task, actor: string, manager: boolean) {
  return manager || task.assignee === actor;
}

export function requireOperator(task: Task, actor: string, manager: boolean) {
  if (!canOperate(task, actor, manager)) throw new ForbiddenException("Claim the task or ask a manager to assign it");
}

export function adviceFor(task: Pick<Task, "category" | "recommendation">) {
  return { recommendedAction: operations[task.category][0], priorityVersion,
    aiRecommendation: task.recommendation === "option_1" ? operations[task.category][0]
      : task.recommendation === "option_2" ? operations[task.category][1] : null };
}

export async function taskDirectory(tx: Transaction, org: string, manager: boolean, actor: string,
  today: string, filters: ReturnType<typeof actionFilters>) {
  const active = sql`t.status in ('open','in_progress')`;
  const { rows: [dashboard] } = await tx.execute<{
    open: number; critical: number; today: number; assigned: number; completed: number; recommendations: number;
  }>(sql`select count(*) filter(where ${active})::int as open,
    count(*) filter(where ${active} and priority='critical')::int as critical,
    count(*) filter(where ${active} and due_date=${today}::date)::int as today,
    count(*) filter(where status in ('open','in_progress','snoozed') and assignee is not null)::int as assigned,
    count(*) filter(where status in ('completed','resolved'))::int as completed,
    count(*) filter(where ${active} and recommendation is not null)::int as recommendations
    from payflow.action_tasks t where organization_id=${org} and ${visible(manager)}`);

  const where = [sql`t.organization_id=${org}`, visible(manager)];
  const { status, category, priority, assignee, due, after, limit } = filters;
  if (status === "active") where.push(sql`t.status in ('open','in_progress','snoozed')`);
  else if (status !== "all") where.push(sql`t.status=${status}`);
  if (category) where.push(sql`t.category=${category}`);
  if (priority) where.push(sql`t.priority=${priority}`);
  if (assignee === "unassigned") where.push(sql`t.assignee is null`);
  else if (assignee) where.push(sql`t.assignee=${assignee === "me" ? actor : assignee}`);
  if (due === "overdue") where.push(sql`t.due_date<${today}::date`);
  else if (due === "today") where.push(sql`t.due_date=${today}::date`);
  else if (due === "week") where.push(sql`t.due_date between ${today}::date and ${today}::date+7`);
  if (after) {
    const { rows: [cursor] } = await tx.execute<{ score: number; dueDate: string }>(sql`
      select t.score,t.due_date::text as "dueDate" from payflow.action_tasks t
      where t.organization_id=${org} and t.id=${after} and ${visible(manager)}`);
    if (cursor) where.push(sql`(-t.score,t.due_date,t.id)>(${-cursor.score},${cursor.dueDate}::date,${after}::uuid)`);
  }
  const { rows } = await tx.execute<Pick<Task, "id" | "category" | "title" | "description" | "amountPaise" | "dueDate" | "priority" |
    "status" | "source" | "resourceId" | "invoiceId" | "customerId" | "assignee" | "recommendation"> & { assignedName: string | null }>(sql`
    select t.id,t.category,t.title,t.description,t.amount_paise::text as "amountPaise",t.due_date::text as "dueDate",
      t.priority,t.status,t.source,t.resource_id as "resourceId",t.invoice_id as "invoiceId",t.customer_id as "customerId",
      t.assignee,u.name as "assignedName",t.recommendation from payflow.action_tasks t
    left join payflow.member m on m."organizationId"=t.organization_id and m."userId"=t.assignee
    left join payflow."user" u on u.id=m."userId"
    where ${sql.join(where, sql` and `)} order by t.score desc,t.due_date,t.id limit ${limit + 1}`);
  const items = rows.slice(0, limit).map(({ recommendation, ...task }) => ({ ...task, ...adviceFor({ ...task, recommendation }) }));
  return { dashboard, items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null };
}

export async function team(tx: Transaction, org: string) {
  return (await tx.execute<{ id: string; name: string; manager: boolean }>(sql`select u.id,u.name,
    m.role ~ '(^|,)(owner|admin|finance_manager)(,|$)' as manager from payflow.member m
    join payflow."user" u on u.id=m."userId" where m."organizationId"=${org} and not m.suspended order by u.name,u.id`)).rows;
}
