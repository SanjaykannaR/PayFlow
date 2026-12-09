import { ConflictException } from "@nestjs/common";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { actionHistory, actionNotifications, actionTasks, approvalRequests, collectionFollowUps, collectionRuns,
  customers, reminderDrafts, riskSchedules, workflowExecutions } from "@payflow/db/schema";
import { actionPriority, dateInIndia } from "../action-center/action-policy.js";
import { team } from "../action-center/action-queries.js";
import { requestScope } from "../approvals/approval-store.js";
import { assignedContext, requestDraftApproval, todayUtc, type Language } from "../collections/collection-policy.js";
import { requireMembership, type Transaction } from "../identity/tenant-access.js";
import { datePlusDays } from "../invoices/invoice-input.js";
import { recordEvent } from "../receivables/audit.js";
import { assessLocked, evidenceFor, scheduleScope } from "../risk/risk-assessment.js";
import type { Definition, Facts, Step } from "./workflow-rules.js";

export type Execution = typeof workflowExecutions.$inferSelect;
export const collectionScope = (org: string, id: string) => and(eq(collectionRuns.organizationId, org), eq(collectionRuns.id, id));
export const draftScope = (org: string, id: string) => and(eq(reminderDrafts.organizationId, org), eq(reminderDrafts.runId, id));

export async function executionFacts(tx: Transaction, run: Execution, definition: Definition, today: string): Promise<Facts> {
  const { organizationId: org, invoiceId, customerId, resourceId } = run;
  if (!customerId) return {};
  const { rows: [context] } = await tx.execute<{
    outstandingPaise: string; daysOverdue: number | null; riskCategory: string | null;
    invoiceStatus: string | null; customerCategory: string; disputeStatus: string | null;
  }>(sql`select coalesce(i.balance_paise, (
      select coalesce(sum(ii.balance_paise),0) from payflow.invoices ii where ii.organization_id=c.organization_id
        and ii.customer_id=c.id and ii.status='issued'
    ))::text as "outstandingPaise",
    case when i.id is null then null
      when i.status='issued' and i.balance_paise>0 then greatest(0,${today}::date-i.due_date) else 0 end as "daysOverdue",
    coalesce(r.category,'insufficient') as "riskCategory",
    case when i.status='issued' and paid.cash>=i.total_paise then 'paid'
      when i.status='issued' and paid.cash>0 then 'partially_paid' else i.status end as "invoiceStatus",
    c.category as "customerCategory",
    case when i.id is not null then coalesce(d.status,'none') end as "disputeStatus"
    from payflow.customers c
    left join payflow.invoices i on i.organization_id=c.organization_id and i.customer_id=c.id and i.id=${invoiceId}
    left join lateral (select sum(p.amount_paise) as cash from payflow.payment_allocation_ledger p
      where p.organization_id=i.organization_id and p.invoice_id=i.id and p.reversed_on is null) paid on true
    left join payflow.risk_schedules s on s.organization_id=c.organization_id and s.customer_id=c.id
    left join payflow.risk_assessments r on r.organization_id=s.organization_id and r.customer_id=s.customer_id and r.id=s.latest_assessment_id
    left join lateral (select status from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
      order by (d.id=${definition.trigger.kind === "dispute_created" ? resourceId : null}) desc nulls last,
        (d.status in (${activeDisputeStatusSql})) desc, d.created_at desc, d.id limit 1) d on true
    where c.organization_id=${org} and c.id=${customerId} and c.archived_at is null`);
  if (!context) throw new ConflictException("Customer is archived or unavailable");
  const facts: Facts = Object.fromEntries(Object.entries(context).filter(([, value]) => value !== null));
  if (definition.conditions.some(({ kind }) => kind === "settledPayments" || kind === "latePayments")) {
    const evidence = await evidenceFor(tx, org, customerId, today);
    const settled = evidence.invoices.filter((invoice) => invoice.settledOn !== null);
    facts.settledPayments = settled.length;
    facts.latePayments = settled.filter((invoice) => invoice.settledOn! > invoice.dueDate).length;
  }
  return facts;
}

export async function eligibleTrigger(tx: Transaction, execution: Execution, definition: Definition, today: string) {
  const { organizationId: org, invoiceId, customerId, resourceId } = execution;
  switch (definition.trigger.kind) {
    case "invoice_due_soon": case "invoice_overdue": {
      const { rows: [row] } = await tx.execute<{ dueDate: string }>(sql`select due_date::text as "dueDate" from payflow.invoices
        where organization_id=${org} and id=${invoiceId} and status='issued' and balance_paise>0`);
      return !!row && execution.occurrence.endsWith(":" + row.dueDate) &&
        (definition.trigger.kind !== "invoice_due_soon" || row.dueDate >= today);
    }
    case "promise_missed": {
      const { rows } = await tx.execute(sql`select 1 from payflow.payment_promises where organization_id=${org}
        and customer_id=${customerId} and id=${resourceId} and due_date<${today}::date
        and (status='open' or (status='kept' and resolved_on>due_date))`);
      return rows.length > 0;
    }
    case "payment_received": {
      const { rows } = await tx.execute(sql`select 1 from payflow.payments p where p.organization_id=${org} and p.id=${resourceId}
        and not exists(select 1 from payflow.payment_actions a where a.organization_id=p.organization_id and a.payment_id=p.id and a.kind='reverse')`);
      return rows.length > 0;
    }
    default: return true;
  }
}

export async function workflowManager(tx: Transaction, org: string, id: string) {
  if (id) {
    await requireMembership(tx, org, id, "write");
    return id;
  }
  return null;
}

export async function databaseAction(tx: Transaction, run: Execution, step: Step, now: Date): Promise<Record<string, unknown>> {
  const { organizationId: org, actorId, invoiceId, customerId } = run;
  const today = dateInIndia(now);
  switch (step.kind) {
    case "create_task": case "notify_manager": {
      const selected = step.kind === "notify_manager" ? await workflowManager(tx, org, String(step.config.manager)) : null;
      const recipients = step.kind !== "notify_manager" ? [] : selected ? [selected] :
        (await team(tx, org)).filter((person) => person.manager).map((person) => person.id);
      for (const recipient of recipients) await requireMembership(tx, org, recipient, "write");
      const priority = actionPriority("workflow_task", today, today, null, null, step.kind === "notify_manager");
      const [task] = await tx.insert(actionTasks).values({ organizationId: org, conditionKey: "workflow:" + run.id + ":" + run.cursor,
        category: "workflow_task", resourceId: run.workflowId, source: "workflow", invoiceId, customerId, title: String(step.config.title),
        description: step.kind === "notify_manager" ? "Review this workflow notification." : "Complete the review requested by this workflow.",
        dueDate: today, assignee: selected, ...priority }).returning();
      await tx.insert(actionHistory).values({ organizationId: org, taskId: task.id, version: task.version, episode: task.episode,
        actorId, assignee: selected, action: "generated" });
      if (recipients.length) await tx.insert(actionNotifications).values(recipients.map((recipient) =>
        ({ organizationId: org, taskId: task.id, recipient, kind: "assigned" })));
      return { taskId: task.id, recipients: recipients.length };
    }
    case "recalculate_risk": {
      const [customer] = await tx.select({ archived: customers.archivedAt }).from(customers)
        .where(and(eq(customers.organizationId, org), eq(customers.id, customerId!))).for("share");
      const [schedule] = await tx.select().from(riskSchedules).where(scheduleScope(org, customerId!)).for("update");
      if (!schedule || !customer || customer.archived) throw new ConflictException("An active customer is required");
      const result = await assessLocked(tx, schedule, false, todayUtc());
      await recordEvent(tx, { organizationId: org, actorId, action: "risk.workflow_recalculated", resourceId: customerId!,
        metadata: { executionId: run.id, assessmentId: result!.id } });
      return { assessmentId: result!.id, score: result!.score, category: result!.category };
    }
    case "schedule_follow_up": {
      if (!invoiceId) throw new ConflictException("This occurrence has no invoice");
      const context = await assignedContext(tx, { organizationId: org, invoiceId });
      if (context.eligibility !== "eligible") throw new ConflictException("This invoice is ineligible for a follow-up");
      const scheduledOn = datePlusDays(today, Number(step.config.days));
      const values = { actorId, scheduledOn, dueAt: new Date(scheduledOn + "T00:00:00Z"), language: step.config.language as Language,
        status: "scheduled" as const, attempts: 0, runId: null, updatedAt: now };
      const [saved] = await tx.insert(collectionFollowUps).values({ organizationId: org, invoiceId, ...values })
        .onConflictDoUpdate({ target: [collectionFollowUps.organizationId, collectionFollowUps.invoiceId], set: values,
          setWhere: sql`${collectionFollowUps.status} not in ('scheduled','running')` }).returning();
      if (!saved) throw new ConflictException("This invoice already has a pending follow-up");
      await recordEvent(tx, { organizationId: org, actorId, action: "collections.follow_up_scheduled", resourceId: invoiceId,
        metadata: { executionId: run.id, scheduledOn, language: values.language } });
      return { scheduledOn, invoiceId };
    }
    case "generate_report": {
      const { rows: [report] } = await tx.execute(sql`select count(*)::int as "openInvoices",
        count(*) filter(where due_date<${today}::date)::int as "overdueInvoices",
        coalesce(sum(balance_paise),0)::text as "outstandingPaise",
        coalesce(sum(balance_paise) filter(where due_date<${today}::date),0)::text as "overduePaise"
        from payflow.invoices where organization_id=${org} and status='issued' and balance_paise>0
          and (${customerId}::uuid is null or customer_id=${customerId}::uuid)`);
      return { title: step.config.title, asOf: today, ...report };
    }
    default: throw new ConflictException("This step cannot execute as a database action");
  }
}

export async function openApproval(tx: Transaction, run: Execution, step: Step) {
  const org = run.organizationId;
  const assignee = await workflowManager(tx, org, String(step.config.manager));
  const [agent] = await tx.select().from(collectionRuns).where(collectionScope(org, run.collectionRunId!));
  const [draft] = await tx.select().from(reminderDrafts).where(draftScope(org, agent.id)).for("update");
  if (!draft) throw new ConflictException("The workflow has no saved reminder");
  const context = await assignedContext(tx, agent);
  if (context.eligibility !== "eligible" || context.customer.email !== draft.recipient ||
    context.invoice.balancePaise !== draft.balanceAtDraft) throw new ConflictException("The reminder is no longer eligible");
  const { approvalRequestId } = await requestDraftApproval(tx, agent, draft, true);
  if (!approvalRequestId) throw new ConflictException("Approval could not be created");
  if (assignee) await tx.update(approvalRequests).set({ assignedTo: assignee }).where(requestScope(org, approvalRequestId));
  return approvalRequestId;
}
