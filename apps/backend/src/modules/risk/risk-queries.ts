import { sql } from "@payflow/db/queries";
import type { RiskCategory } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { page } from "../receivables/input.js";
import { tenantThresholds } from "./risk-assessment.js";

export const todayUtc = () => new Date().toISOString().slice(0, 10);
type Category = RiskCategory | "pending";
type DirectoryRow = { id: string; name: string; assessmentId: string | null; category: Category;
  score: number | null; outstandingPaise: string; calculatedAt: Date | null };

function currentCustomers(org: string) {
  return sql`
    select c.id,c.name,a.id as "assessmentId",coalesce(a.category,'pending') as category,a.score,a.calculated_at as "calculatedAt",
      coalesce(a.outstanding_paise,(select sum(i.balance_paise) from payflow.invoices i
        where i.organization_id=c.organization_id and i.customer_id=c.id and i.status='issued'),0)::text as "outstandingPaise",
      a.invoice_results
    from payflow.customers c
    left join payflow.risk_schedules s on s.organization_id=c.organization_id and s.customer_id=c.id
    left join payflow.risk_assessments a on a.organization_id=s.organization_id and a.customer_id=s.customer_id and a.id=s.latest_assessment_id
    where c.organization_id=${org} and c.archived_at is null
  `;
}

export async function riskDirectory(tx: Transaction, org: string, limit: number, after?: string, category?: Category, q?: string) {
  const { rows } = await tx.execute<DirectoryRow>(sql`
    select id,name,"assessmentId",category,score,"outstandingPaise","calculatedAt" from (${currentCustomers(org)}) r
    where true ${after ? sql`and id>${after}` : sql``}
      ${category ? sql`and category=${category}` : sql``} ${q ? sql`and strpos(lower(name),lower(${q}))>0` : sql``}
    order by id limit ${limit + 1}
  `);
  return page(rows, limit);
}

export async function riskDashboard(tx: Transaction, org: string, date: string) {
  const current = currentCustomers(org);
  const { rows: distribution } = await tx.execute<{ category: Category; count: number; outstandingPaise: string }>(sql`
    select category,count(*)::int as count,sum("outstandingPaise"::numeric)::text as "outstandingPaise"
    from (${current}) r group by category
  `);
  const { rows: trends } = await tx.execute<{ date: string; low: number; medium: number; high: number; insufficient: number }>(sql`
    select d.day::date::text as date,
      count(*) filter (where a.category='low')::int as low,
      count(*) filter (where a.category='medium')::int as medium,
      count(*) filter (where a.category='high')::int as high,
      count(*) filter (where a.category='insufficient')::int as insufficient
    from generate_series((${date}::date-28)::timestamp,${date}::date::timestamp,interval '7 days') d(day)
    left join payflow.customers c on c.organization_id=${org} and c.archived_at is null
    left join lateral (
      select category from payflow.risk_assessments a where a.organization_id=c.organization_id and a.customer_id=c.id
        and a.calculated_on<=d.day::date order by a.calculated_on desc,a.calculated_at desc,a.id desc limit 1
    ) a on true
    group by d.day order by d.day
  `);
  const { rows: invoices } = await tx.execute<{ id: string; number: string; customerId: string; customer: string;
    score: number; category: RiskCategory; outstandingPaise: string; daysOverdue: number }>(sql`
      select i.id,i.number,r.id as "customerId",r.name as customer,i.score,i.category,i."outstandingPaise",i."daysOverdue"
      from (${current}) r cross join lateral jsonb_to_recordset(r.invoice_results)
        as i(id uuid,number text,score integer,category text,"outstandingPaise" text,"daysOverdue" integer)
      where i.score is not null order by i.score desc,i."daysOverdue" desc,i.id limit 10
  `);
  const { rows: changes } = await tx.execute<{ id: string; customerId: string; customer: string; score: number | null;
    fromScore: number | null; category: RiskCategory; fromCategory: RiskCategory; calculatedAt: Date }>(sql`
    select a.id,a.customer_id as "customerId",c.name as customer,a.score,p.score as "fromScore",
      a.category,p.category as "fromCategory",a.calculated_at as "calculatedAt"
    from payflow.risk_assessments a join payflow.customers c on c.organization_id=a.organization_id and c.id=a.customer_id
    join lateral (
      select score,category from payflow.risk_assessments p where p.organization_id=a.organization_id and p.customer_id=a.customer_id
        and (p.calculated_at,p.id)<(a.calculated_at,a.id) order by p.calculated_at desc,p.id desc limit 1
    ) p on true
    where a.organization_id=${org} and c.archived_at is null and a.calculated_on>=${date}::date-30
      and (p.score is distinct from a.score or p.category<>a.category)
    order by a.calculated_at desc,a.id desc limit 10
  `);
  return { assessedCustomers: distribution.filter((row) => row.category !== "pending").reduce((sum, row) => sum + row.count, 0),
    distribution, trends, invoices, changes, thresholds: await tenantThresholds(tx, org) };
}

export async function riskTimeline(tx: Transaction, org: string, customer: string, before?: string) {
  const { rows } = await tx.execute<{ id: string; score: number | null; category: RiskCategory; version: string; calculatedAt: Date;
    mediumFrom: number; highFrom: number; thresholdRevision: number; calculatedOn: string }>(sql`
      select id,score,category,version,calculated_at as "calculatedAt",calculated_on::text as "calculatedOn",
        threshold_revision as "thresholdRevision",medium_from as "mediumFrom",high_from as "highFrom"
      from payflow.risk_assessments a where organization_id=${org} and customer_id=${customer}
      ${before ? sql`and (calculated_at,id)<(select p.calculated_at,p.id from payflow.risk_assessments p
        where p.organization_id=${org} and p.customer_id=${customer} and p.id=${before})` : sql``}
      order by calculated_at desc,id desc limit 25
  `);
  return page(rows, 24);
}

export async function riskRecords(tx: Transaction, org: string, customer: string, date: string) {
  const { rows: [current] } = await tx.execute<{
    invoices: { id: string; number: string; dueDate: string; balancePaise: string }[];
    promises: { id: string; status: string; dueDate: string; amountPaise: string; resolvedOn: string | null }[];
    disputes: { id: string; invoiceId: string; number: string; status: string; reason: string;
      history: { status: string; note: string | null; date: Date }[] }[];
  }>(sql`
    with invoices as (
      select id,number,due_date::text as "dueDate",balance_paise::text as "balancePaise"
      from payflow.invoices where organization_id=${org} and customer_id=${customer} and status='issued' and balance_paise>0
      order by due_date,id limit 12
    ), promises as (
      select id,case when status='open' and due_date<${date} then 'missed'
        when status='kept' and resolved_on>due_date then 'kept_late' else status end as status,
        due_date::text as "dueDate",amount_paise::text as "amountPaise",resolved_on::text as "resolvedOn"
      from payflow.payment_promises where organization_id=${org} and customer_id=${customer}
      order by created_at desc,id limit 12
    ), disputes as (
      select d.id,d.invoice_id as "invoiceId",i.number,d.status,d.reason,
        coalesce((select jsonb_agg(jsonb_build_object('status',h.to_status,'note',h.note,'date',h.created_at) order by h.sequence)
          from payflow.dispute_history h where h.organization_id=d.organization_id and h.dispute_id=d.id),'[]'::jsonb) as history
      from payflow.disputes d join payflow.invoices i on i.organization_id=d.organization_id and i.id=d.invoice_id
      where d.organization_id=${org} and i.customer_id=${customer} order by d.updated_at desc,d.id limit 12
    )
    select coalesce((select jsonb_agg(to_jsonb(i)) from invoices i),'[]'::jsonb) as invoices,
      coalesce((select jsonb_agg(to_jsonb(p)) from promises p),'[]'::jsonb) as promises,
      coalesce((select jsonb_agg(to_jsonb(d)) from disputes d),'[]'::jsonb) as disputes
  `);
  return current;
}
