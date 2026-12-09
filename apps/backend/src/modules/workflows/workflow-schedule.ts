import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { workflowExecutions, workflows, workflowVersions } from "@payflow/db/schema";
import { dateInIndia } from "../action-center/action-policy.js";
import type { Transaction } from "../identity/tenant-access.js";
import { definitionInput, nextOccurrence, type Trigger } from "./workflow-rules.js";

export const workflowScope = (org: string, id: string) => and(eq(workflows.organizationId, org), eq(workflows.id, id));
export const executionScope = (org: string, id: string) => and(eq(workflowExecutions.organizationId, org), eq(workflowExecutions.id, id));
const timeTriggers = ["invoice_due_soon", "invoice_overdue", "promise_missed"];
export const nextScan = (trigger: Trigger, now: Date) => nextOccurrence(trigger, now) ??
  (timeTriggers.includes(trigger.kind) ? now : null);

export async function versionFor(tx: Transaction, org: string, id: string, version: number) {
  const [saved] = await tx.select({ definition: workflowVersions.definition }).from(workflowVersions)
    .where(and(eq(workflowVersions.organizationId, org), eq(workflowVersions.workflowId, id), eq(workflowVersions.version, version)));
  return definitionInput(saved.definition);
}

const due = sql`${workflows.nextAt} <= clock_timestamp() and ${workflows.activeSince} is not null`;
const batchSize = 100;

export async function admitScheduled(db: ReturnType<typeof drizzle>, now: Date) {
  const candidates = await db.select({ org: workflows.organizationId, id: workflows.id }).from(workflows)
    .where(due).orderBy(workflows.nextAt, workflows.id).limit(25);
  let failed = false;
  for (const { org, id } of candidates) {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local statement_timeout = '10s'`);
      const [workflow] = await tx.select().from(workflows).where(and(workflowScope(org, id), due))
        .for("no key update", { skipLocked: true });
      if (!workflow) return;
      const { trigger } = await versionFor(tx, org, id, workflow.version);
      const today = dateInIndia(now);
      const start = workflow.scannedOn ?? dateInIndia(workflow.activeSince!);
      const upcoming = nextOccurrence(trigger, now);
      let nextAt = upcoming ?? new Date(now.getTime() + 60_000);
      let scannedOn = workflow.scannedOn;
      if (upcoming) {
        await tx.insert(workflowExecutions).values({ organizationId: org, workflowId: id, version: workflow.version,
          actorId: workflow.actorId, occurrence: trigger.kind + ":" + workflow.nextAt!.toISOString() }).onConflictDoNothing();
      } else {
        const missed = trigger.kind === "promise_missed";
        const offset = missed ? 1 : Number(trigger.config.days) * (trigger.kind === "invoice_due_soon" ? -1 : 1);
        const sources = missed
          ? sql`select p.id, null::uuid as invoice_id, p.customer_id, p.due_date
            from payflow.payment_promises p where p.organization_id=${org}
              and (p.status='open' or (p.status='kept' and p.resolved_on>p.due_date))
              and p.due_date between ${start}::date-1 and ${today}::date-1`
          : sql`select i.id, i.id as invoice_id, i.customer_id, i.due_date from payflow.invoices i
            where i.organization_id=${org} and i.status='issued' and i.balance_paise>0
              and i.due_date<=${today}::date - ${offset}::integer and i.due_date>=${start}::date - ${offset}::integer
              and (${trigger.kind} <> 'invoice_due_soon' or i.due_date>=${today}::date)`;
        const result = await tx.execute(sql`with candidates as (
          select s.*, ${trigger.kind} || ':' || s.id || ':' || s.due_date::text as occurrence
          from (${sources}) s
          join payflow.customers c on c.organization_id=${org} and c.id=s.customer_id and c.archived_at is null
          where s.due_date + ${offset}::integer between ${start}::date and ${today}::date
        ) insert into payflow.workflow_executions
          (organization_id,workflow_id,version,actor_id,occurrence,resource_id,invoice_id,customer_id)
        select ${org},${id},${workflow.version},${workflow.actorId},s.occurrence,s.id,s.invoice_id,s.customer_id
        from candidates s where not exists (
          select 1 from payflow.workflow_executions e
          where e.organization_id=${org} and e.workflow_id=${id} and e.occurrence=s.occurrence
        ) order by s.due_date,s.id limit ${batchSize}
        on conflict (organization_id,workflow_id,occurrence) do nothing`);
        if (result.rowCount === batchSize) nextAt = now;
        else scannedOn = today;
      }
      await tx.update(workflows).set({ nextAt, scannedOn }).where(workflowScope(org, id));
    }).catch(() => { failed = true; });
  }
  if (failed) throw new Error("Some workflow schedules could not be projected");
}
