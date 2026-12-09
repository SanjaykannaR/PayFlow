import { activeDisputeStatusSql, sql } from "@payflow/db/queries";
import { reminderInvalid } from "../approvals/approval-service.js";
import { sevenDayCash } from "../cash-flow/cash-data.js";
import { eligibleReminderDrafts } from "../collections/reminders.service.js";
import type { Transaction } from "../identity/tenant-access.js";
import { actionPriority, type Category } from "./action-policy.js";

type Fact = {
  category: Category; source: string; resourceId: string; customerId: string | null; invoiceId: string | null;
  title: string; description: string; dueDate: string; amountPaise: string | null; risk: string | null; urgent: boolean;
  conditionResource: string;
};

function cashForecast(org: string, today: string) {
  // Aged, undisputed receipts are expected at day seven in the Overview forecast.
  return sql`select p.cash_paise::text as "cashPaise", p.outflows_paise::text as "outflowsPaise",
    p.updated_at as "updatedAt", p.updated_at>statement_timestamp()-interval '24 hours' as fresh,
    (p.cash_paise + movements.net + f.inflow - p.outflows_paise)::text as "projectedPaise",
    f.inflow::text as "inflowPaise", movements.net::text as "netReceiptsPaise"
    from payflow.action_cash_plans p cross join lateral (
      select coalesce(sum(i.balance_paise-coalesce((select least(i.balance_paise,coalesce(d.amount_paise,i.balance_paise))
        from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
          and d.status in (${activeDisputeStatusSql})),0)),0) as inflow from payflow.invoices i
      join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
      where i.organization_id=p.organization_id and i.status='issued' and i.balance_paise>0
        and i.due_date<=${today}::date+7 and c.archived_at is null
    ) f cross join lateral (
      select coalesce(sum(case when b.created_at>p.updated_at and b.received_on>=(p.updated_at at time zone 'Asia/Kolkata')::date
        then b.amount_paise else 0 end),0)
        - coalesce(sum(case when x.created_at>p.updated_at and
          (b.created_at<=p.updated_at or b.received_on>=(p.updated_at at time zone 'Asia/Kolkata')::date)
          then b.amount_paise else 0 end),0) as net
      from payflow.payments b left join payflow.payment_actions x on x.organization_id=b.organization_id
        and x.payment_id=b.id and x.kind='reverse'
      where b.organization_id=p.organization_id and (b.created_at>p.updated_at or x.created_at>p.updated_at)
    ) movements where p.organization_id=${org}`;
}

export async function cashPosition(tx: Transaction, org: string, today: string) {
  const { rows: [plan] } = await tx.execute<{
    cashPaise: string; outflowsPaise: string; updatedAt: Date; fresh: boolean; projectedPaise: string; inflowPaise: string; netReceiptsPaise: string;
  }>(cashForecast(org, today));
  return plan ?? null;
}

export async function actionFacts(tx: Transaction, org: string, today: string) {
  const drafts = eligibleReminderDrafts(tx, org);
  const projection = await sevenDayCash(tx, org, today);
  const { rows } = await tx.execute<Fact>(sql`
    with risk as (
      select s.customer_id,a.category,a.calculated_at
      from payflow.risk_schedules s join payflow.risk_assessments a on a.organization_id=s.organization_id
        and a.customer_id=s.customer_id and a.id=s.latest_assessment_id where s.organization_id=${org}
    ), open_invoice as (
      select i.id,i.number,i.customer_id,i.due_date,i.balance_paise,c.name,r.category as risk
      from payflow.invoices i join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
      left join risk r on r.customer_id=i.customer_id
      where i.organization_id=${org} and i.status='issued' and i.balance_paise>0 and c.archived_at is null
    ), cash as (${cashForecast(org, today)}), drafts as (select * from ${drafts}), facts as (
      select case when i.due_date<${today}::date then 'overdue_invoice' else 'upcoming_deadline' end as category,
        'invoice' as source,i.id as "resourceId",i.customer_id as "customerId",i.id as "invoiceId",
        case when i.due_date<${today}::date then 'Follow up on ' else 'Review upcoming deadline for ' end||i.number as title,
        i.name||' has a balance on this invoice.' as description,i.due_date as "dueDate",
        i.balance_paise::numeric as "amountPaise",i.risk,false as urgent
      from open_invoice i where i.due_date<=${today}::date+7
      union all
      select 'high_risk','risk',i.customer_id,i.customer_id,null,'Review risk for '||i.name,
        'The latest assessment is high and invoices are still outstanding.',
        (r.calculated_at at time zone 'Asia/Kolkata')::date+1,sum(i.balance_paise),r.category,false
      from open_invoice i join risk r on r.customer_id=i.customer_id and r.category='high'
      group by i.customer_id,i.name,r.category,r.calculated_at
      union all
      select 'pending_approval','approval',a.id,a.customer_id,a.invoice_id,'Review a pending AI approval',
        'An AI collection action needs a human decision.',(a.expires_at at time zone 'Asia/Kolkata')::date,
        a.amount_paise::numeric,r.category,a.priority
      from payflow.approval_requests a left join risk r on r.customer_id=a.customer_id
      where a.organization_id=${org} and a.status='pending' and a.expires_at>statement_timestamp()
        and (a.agent_run_id is not null or a.type in ('reminder','formal_communication')) and not ${reminderInvalid}
      union all
      select 'pending_approval','legacy_reminder',d.id,i.customer_id,i.id,'Review reminder for '||i.number,
        'A reminder draft is awaiting human review.',(d.created_at at time zone 'Asia/Kolkata')::date+1,
        i.balance_paise,i.risk,false
      from drafts d join open_invoice i on i.id=d.invoice_id
      where not exists(select 1 from payflow.approval_requests a where a.organization_id=${org} and a.resource_id=d.id
        and a.type in ('reminder','formal_communication'))
      union all
      select 'unmatched_bank','bank',b.id,null,null,
        case when b.amount_paise>0 then 'Reconcile a bank credit' else 'Review an unmatched bank debit' end,
        case when b.amount_paise>0 then 'An imported credit is awaiting a payment or invoice match.'
          else 'An imported debit needs classification in Reconciliation.' end,
        b.posted_on+2,abs(b.amount_paise::numeric),null,false
      from payflow.bank_transactions b where b.organization_id=${org} and b.status='unmatched'
      union all
      select 'broken_promise','promise',p.id,p.customer_id,null,'Review missed promise from '||c.name,
        'The payment promise is still open after its due date.',p.due_date,p.amount_paise,r.category,false
      from payflow.payment_promises p join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
      left join risk r on r.customer_id=p.customer_id
      where p.organization_id=${org} and p.status='open' and p.due_date<${today}::date and c.archived_at is null
      union all
      select 'unresolved_dispute','dispute',d.id,i.customer_id,i.id,'Review dispute on '||i.number,
        'An open dispute needs review before ordinary collection outreach.',(d.created_at at time zone 'Asia/Kolkata')::date+3,
        least(i.balance_paise,coalesce(d.amount_paise,i.balance_paise)),r.category,d.priority in ('high','urgent')
      from payflow.disputes d join payflow.invoices i on i.organization_id=d.organization_id and i.id=d.invoice_id
      left join risk r on r.customer_id=i.customer_id
      where d.organization_id=${org} and d.status in (${activeDisputeStatusSql})
      union all
      select 'cash_shortage','cash',${org}::uuid,null,null,'Review a potential seven-day cash shortage',
        'Available cash and expected receipts may fall short of planned outflows.',
        ${today}::date+7,-"projectedPaise"::numeric,null,true
      from cash where ${!projection} and fresh and "projectedPaise"::numeric<0
      union all
      select 'failed_automation','follow_up',f.invoice_id,i.customer_id,i.id,'Review failed follow-up for '||i.number,
        'The scheduled collection follow-up requires operator review.',
        (f.updated_at at time zone 'Asia/Kolkata')::date,i.balance_paise,i.risk,false
      from payflow.collection_follow_ups f join open_invoice i on i.id=f.invoice_id
      where f.organization_id=${org} and f.status='failed'
      union all
      select 'failed_automation','failed_approval',a.id,a.customer_id,a.invoice_id,'Review a failed approval execution',
        'An authorized action could not be executed.',(a.updated_at at time zone 'Asia/Kolkata')::date,
        a.amount_paise::numeric,r.category,a.priority
      from payflow.approval_requests a left join risk r on r.customer_id=a.customer_id
      where a.organization_id=${org} and a.status='failed' and a.delivery_id is null
      union all
      select 'failed_automation','delivery',l.id,i.customer_id,i.id,'Review reminder delivery for '||i.number,
        case when l.status='uncertain' then 'Confirm the outcome with the email provider before trying again.'
          else 'The delivery failed or was blocked.' end,(l.updated_at at time zone 'Asia/Kolkata')::date,
        i.balance_paise,i.risk,l.status='uncertain'
      from payflow.reminder_deliveries l join payflow.reminder_approvals a on a.organization_id=l.organization_id and a.id=l.approval_id
      join payflow.reminder_drafts d on d.organization_id=a.organization_id and d.id=a.draft_id
      join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
      join open_invoice i on i.id=r.invoice_id
      where l.organization_id=${org} and l.status in ('failed','blocked','uncertain')
    )
    select f.category,f.source,f."resourceId",f."customerId",f."invoiceId",f.title,f.description,
      f."dueDate"::text,f."amountPaise"::text,f.risk,f.urgent,
      coalesce(a.resource_id,f."resourceId") as "conditionResource"
    from facts f left join payflow.approval_requests a on a.organization_id=${org} and a.id=f."resourceId"
      and f.source='approval' and a.type in ('reminder','formal_communication')
  `);
  if (BigInt(projection?.shortagePaise ?? "0") > 0n && projection) {
    rows.push({ category: "cash_shortage", source: "cash_flow", resourceId: org, customerId: null, invoiceId: null,
      title: "Review a potential seven-day cash shortage", description: "The expected Cash Flow forecast falls below zero.",
      dueDate: projection.shortageDates[0] ?? today, amountPaise: projection.shortagePaise, risk: null, urgent: true, conditionResource: org });
  }
  return rows.map(({ risk, urgent, conditionResource, ...row }) => ({
    ...row, ...actionPriority(row.category, row.dueDate, today, row.amountPaise, risk, urgent),
    key: row.category + ":" + (row.category === "pending_approval" ? "review" : row.source) + ":" + conditionResource,
  }));
}
