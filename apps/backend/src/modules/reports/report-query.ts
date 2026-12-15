import { sql } from "@payflow/db/queries";
import { invoiceFactQuery } from "../analytics/overview-queries.js";
import type { Period } from "../analytics/overview-input.js";
import type { Transaction } from "../identity/tenant-access.js";
import type { Filters, Kind } from "./report-input.js";

export type Row = { date: string; label: string; detail: string; customer: string; value: string | null; href: string; bucket: string };
export type Summary = Record<string,string|null>;
export type Series = { label: string; value: string };
export type Dataset = { metrics: Summary; chart: Series[]; recoveryTrend: Series[]; items: Row[]; total: number; context?: string[] };

function records(type: Kind, org: string, p: Period, f: Filters) {
  const link = sql`'/workspace/invoices?invoice=' || id`;
  const selected = sql`date between ${p.from} and ${p.to}`;
  const invoice = (detail: ReturnType<typeof sql>, amount: ReturnType<typeof sql>, where: ReturnType<typeof sql>, date = sql`"dueDate"`) =>
    sql`select ${date} date, number label, customer, ${detail} detail, (${amount})::text value, ${link} href, (${detail}) bucket from inv where ${where}`;
  const receipts = sql`select date::text,case when amount<0 then 'Reversal' else 'Receipt' end label,customer,method detail,amount::text value,
    '/workspace/payments/'||id href,to_char(date,'YYYY-MM') bucket from cash where ${selected}`;
  switch (type) {
    case "payments": return receipts;
    case "statement": return sql`${invoice(sql`'Invoice'::text`,sql`gross`,sql`"issuedOn" between ${p.from} and ${p.to}`,sql`"issuedOn"`)}
      union all select date::text,'Payment '||method,customer,'Cash movement',(-amount)::text,'/workspace/payments/'||id,'Cash movement' from cash where ${selected}
      union all select (c.created_at at time zone 'UTC')::date::text,'Credit on '||i.number,i.customer,'Credit',(-c.amount_paise)::text,'/workspace/invoices?invoice='||i.id,'Credit'
      from payflow.invoice_credits c join inv i on i.id=c.invoice_id where c.organization_id=${org} and (c.created_at at time zone 'UTC')::date between ${p.from} and ${p.to}
      union all select "closedOn",number,customer,'Cancellation',(-greatest(0,gross-credit::numeric-paid_amount))::text,${link},'Cancellation'
        from inv where state='cancelled' and "closedOn" between ${p.from} and ${p.to}
      union all select (a.created_at at time zone 'UTC')::date::text,i.number,i.customer,'Write-off',(-(a.metadata->>'amountPaise')::numeric)::text,
        '/workspace/invoices?invoice='||i.id,'Write-off' from payflow.audit_events a join inv i on i.id::text=a.resource_id::text
        where a.organization_id=${org} and a.action='invoice.written_off' and a.created_at>=${start(p)} and a.created_at<${end(p)}`;
    case "behavior": return invoice(sql`case when late=0 then 'On time' else 'Late' end`,sql`late`,sql`settled`,sql`"latestReceipt"`);
    case "performance": return invoice(sql`state`,sql`paid::numeric`,sql`cohort`);
    case "outstanding": return invoice(sql`state`,sql`balance`,sql`balance>0`);
    case "overdue": case "aging": return invoice(sql`case when age<=0 then 'Current' when age<=30 then '1-30 days' when age<=60 then '31-60 days' when age<=90 then '61-90 days' else '91+ days' end`,sql`balance`,sql`balance>0 ${type==="overdue"?sql`and age>0`:sql``}`);
    case "risk": return sql`select coalesce(c.calculated_on::text,${p.to}) date,c.name label,c.name customer,c.category detail,c.score::text value,'/workspace/risk-intelligence/'||c.id href,c.category bucket from clients c
      where true ${f.status?sql`and exists(select 1 from inv where "customerId"=c.id)`:sql``}`;
    case "disputes": return sql`select (d.created_at at time zone 'UTC')::date::text date,'Case '||d.case_number label,i.customer,h.to_status detail,
      coalesce(d.amount_paise,i.gross)::text value,'/workspace/disputes/'||d.id href,h.to_status bucket from payflow.disputes d join inv i on i.id=d.invoice_id
      join lateral(select to_status from payflow.dispute_history where organization_id=d.organization_id and dispute_id=d.id and created_at<${end(p)} order by sequence desc limit 1) h on true
      where d.organization_id=${org} and d.created_at>=${start(p)} and d.created_at<${end(p)}`;
    case "activity": return sql`select (r.created_at at time zone 'UTC')::date::text date,i.number||' / '||r.source label,i.customer,
      coalesce(r.outcome,case when r.expires_at<now() then 'expired' else 'running' end) detail,'1' value,'/workspace/invoices?invoice='||i.id href,
      coalesce(r.outcome,case when r.expires_at<now() then 'expired' else 'running' end) bucket from payflow.collection_runs r join inv i on i.id=r.invoice_id where r.organization_id=${org} and r.created_at>=${start(p)} and r.created_at<${end(p)}`;
    case "workflows": return sql`select (e.created_at at time zone 'UTC')::date::text date,w.name label,coalesce(c.name,'Organization') customer,
      e.status detail,'1' value,'/workspace/workflows/'||w.id href,e.status bucket from payflow.workflow_executions e join payflow.workflows w on w.organization_id=e.organization_id and w.id=e.workflow_id
      left join inv i on i.id=e.invoice_id left join clients c on c.id=coalesce(e.customer_id,i."customerId")
      where e.organization_id=${org} and e.created_at>=${start(p)} and e.created_at<${end(p)}
      ${f.status?sql`and i.id is not null`:sql``} ${f.customer||f.risk?sql`and c.id is not null`:sql``}`;
    default: throw new Error("Use the Cash Flow projection");
  }
}
const start = (p: Period) => sql`(${p.from}::date::timestamp at time zone 'UTC')`;
const end = (p: Period) => sql`((${p.to}::date+1)::timestamp at time zone 'UTC')`;

export async function dataset(tx: Transaction, org: string, type: Kind, p: Period, f: Filters, limit = 25, onlyMetrics = false) {
  const cash = f.status ? sql`select a.id,a.date,a.amount,i.customer,'Allocation' method from allocation_events a join inv i on i.id=a.invoice_id` :
    sql`select e.id,e.event_on date,e.amount_paise amount,c.name customer,e.method from payflow.payment_cash_events e join clients c on c.id=e.customer_id
      where e.organization_id=${org} and e.event_on between ${p.from} and ${p.to}`;
  const result = await tx.execute<Dataset>(sql`with clients as (
    select c.id,c.name,r.calculated_on,r.score,coalesce(r.category,'unassessed') category from payflow.customers c
    left join lateral(select category,score,calculated_on from payflow.risk_assessments where organization_id=c.organization_id and customer_id=c.id and calculated_on<=${p.to} and calculated_at<${end(p)} order by calculated_on desc,calculated_at desc,id desc limit 1) r on true
    where c.organization_id=${org} ${f.customer?sql`and c.id=${f.customer}`:sql``} ${f.risk?sql`and coalesce(r.category,'unassessed')=${f.risk}`:sql``}
  ), base as (select f.*, "totalPaise"::numeric gross,paid::numeric paid_amount,
    case when status='cancelled' and "closedOn"<=${p.to} then 0 else greatest(0,"totalPaise"::numeric-paid::numeric-credit::numeric-"writeOff"::numeric) end balance,
    ${p.to}::date-"dueDate"::date age,greatest(0,"latestReceipt"::date-"dueDate"::date) late
    from (${invoiceFactQuery(org,p.to)}) f join clients c on c.id=f."customerId"
  ), classified as (select *,case when status in ('cancelled','written_off') and "closedOn"<=${p.to} then status when balance=0 then 'settled' when paid_amount>0 then 'partial' else 'open' end state,
    paid_amount>=gross and "latestReceipt" between ${p.from} and ${p.to} settled from base
  ), inv as (select *,state<>'cancelled' and "dueDate" between ${p.from} and ${p.to} cohort from classified where true ${f.status?sql`and state=${f.status}`:sql``}),
  allocation_events as (
    select a.payment_id id,a.invoice_id,a.applied_on date,a.amount_paise amount,a.applied_on from payflow.payment_allocation_ledger a where a.organization_id=${org} and a.applied_on between ${p.from} and ${p.to}
    union all select a.payment_id,a.invoice_id,a.reversed_on,-a.amount_paise,a.applied_on from payflow.payment_allocation_ledger a where a.organization_id=${org} and a.reversed_on between ${p.from} and ${p.to}
  ), cash as (${cash}), recovered as (select to_char(a.date,'YYYY-MM') label,sum(amount) value from allocation_events a join inv i on i.id=a.invoice_id where a.applied_on>i."dueDate"::date group by 1),
  totals as (select coalesce(sum(gross) filter(where "issuedOn">=${p.from}),0) sales,coalesce(sum(balance),0) ar,
    round(100*sum(balance) filter(where age>0)/nullif(sum(balance),0),2) overdue,
    round(100.0*count(*) filter(where settled and late=0)/nullif(count(*) filter(where settled),0),2) ontime,
    round(avg(late) filter(where settled),2) delay,round(100*sum(paid_amount) filter(where cohort)/nullif(sum(gross-credit::numeric) filter(where cohort),0),2) efficiency,
    coalesce(sum(least(balance,coalesce("disputedPaise"::numeric,balance))) filter(where disputed),0) disputed from inv),
  records as (${onlyMetrics?sql`select null::text date,null::text label,null::text customer,null::text detail,null::text value,null::text href,null::text bucket where false`:records(type,org,p,f)}),
  buckets as (select bucket label,${["behavior","risk","activity","workflows"].includes(type)?sql`count(*)`:sql`sum(value::numeric)`}::text value from records group by bucket)
  select jsonb_build_object('invoiced',sales::text,'outstanding',ar::text,'collected',(select coalesce(sum(amount),0)::text from cash),
    'overdue',case when ar>0 then coalesce(overdue,0)::text end,'ontime',ontime::text,'delay',delay::text,'efficiency',efficiency::text,'disputed',disputed::text,
    'dso',case when ${p.to}::date-${p.from}::date>=29 then round(ar*(${p.to}::date-${p.from}::date+1)/nullif(sales,0),2)::text end,
    'recovery',(select coalesce(sum(value),0)::text from recovered)) metrics,
    coalesce((select jsonb_agg(to_jsonb(b) order by label) from buckets b),'[]') chart,
    coalesce((select jsonb_agg(jsonb_build_object('label',label,'value',value::text) order by label) from recovered),'[]') "recoveryTrend",
    (select count(*)::int from records) total,coalesce((select jsonb_agg(to_jsonb(t)) from
      (select * from records order by date desc,label,href,detail,value limit ${limit} offset ${(f.page-1)*25}) t),'[]') items from totals`);
  return result.rows[0];
}

