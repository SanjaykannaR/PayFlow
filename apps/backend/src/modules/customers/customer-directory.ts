import { BadRequestException } from "@nestjs/common";
import { activeDisputeStatusSql, sql } from "@payflow/db/queries";
import type { Transaction } from "../identity/tenant-access.js";
import { invoiceRiskRules } from "../analytics/receivables-summary.js";
import { csvLine, directoryMetrics } from "./customer-csv.js";
import { customerFields, type directoryInput } from "./customer-input.js";

export const directorySize = 25;
type Filters = ReturnType<typeof directoryInput>;
type DirectoryRow = {
  id: string; name: string; companyName: string | null; contactPerson: string | null;
  email: string | null; phone: string | null; gstin: string | null; billingAddress: string | null;
  paymentTermsDays: number | null; creditLimitPaise: string | null; collectionPreference: "email" | "paused";
  category: "standard" | "priority" | "strategic";
  outstandingPaise: string; overduePaise: string; lastPaymentDate: string | null;
  status: "active" | "archived"; risk: "low" | "elevated" | "high" | "unrated";
};

const sortKeys = {
  name: sql`lower(d.name)`,
  outstanding: sql`d."outstandingPaise"::numeric`,
  overdue: sql`d."overduePaise"::numeric`,
  "last-payment": sql`d."lastPaymentDate"`,
};

export async function customerDirectory(tx: Transaction, org: string, filters: Filters, forExport = false) {
  const today = new Date().toISOString().slice(0, 10);
  const rule = invoiceRiskRules;
  const direction = filters.direction === "desc" ? sql`desc` : sql`asc`;
  const limit = forExport ? 5_001 : directorySize;
  const offset = forExport ? 0 : (filters.page - 1) * limit;
  const base = sql`
    with base as (
      select c.* from payflow.customers c where c.organization_id = ${org}
        and (${filters.status} = 'all' or (c.archived_at is null) = (${filters.status} = 'active'))
        and (${filters.q} = '' or strpos(lower(concat_ws(' ', c.name, c.company_name, c.contact_person,
          c.email, c.phone, c.gstin)), lower(${filters.q})) > 0)
    ), assets as (
      select i.customer_id,
        sum(i.balance_paise) as outstanding,
        sum(i.balance_paise) filter (where i.due_date < ${today}) as overdue,
        max(least(100, case when i.due_date >= ${today} then 0
          when ${today}::date - i.due_date <= 30 then ${rule.first}
          when ${today}::date - i.due_date <= 60 then ${rule.second} else ${rule.severe} end
          + case when exists (select 1 from payflow.disputes dp where dp.organization_id=i.organization_id
            and dp.invoice_id=i.id and dp.status in (${activeDisputeStatusSql})) then ${rule.dispute} else 0 end)) as score
      from payflow.invoices i join base c on c.id=i.customer_id and c.organization_id=i.organization_id
      where i.status='issued' and i.balance_paise > 0
      group by i.customer_id
    ), received as (
      select p.customer_id, max(p.received_on) as last_payment
      from payflow.payments p join base c on c.id=p.customer_id and c.organization_id=p.organization_id
      where not exists(select 1 from payflow.payment_actions r where r.organization_id=p.organization_id
        and r.payment_id=p.id and r.kind='reverse')
      group by p.customer_id
    ), directory as (
      select c.id,c.name,c.email,c.phone,c.gstin,c.company_name as "companyName",
        c.contact_person as "contactPerson",c.billing_address as "billingAddress",
        c.payment_terms_days as "paymentTermsDays",c.credit_limit_paise::text as "creditLimitPaise",
        c.collection_preference as "collectionPreference",c.category,
        case when c.archived_at is null then 'active' else 'archived' end as status,
        case when a.score is null then 'unrated' when a.score >= ${rule.high} then 'high'
          when a.score >= ${rule.elevated} then 'elevated' else 'low' end as risk,
        coalesce(a.outstanding,0)::text as "outstandingPaise",coalesce(a.overdue,0)::text as "overduePaise",
        r.last_payment::text as "lastPaymentDate"
      from base c left join assets a on a.customer_id=c.id left join received r on r.customer_id=c.id
    ), filtered as (
      select * from directory where ${filters.risk} = 'all' or risk = ${filters.risk}
    )`;
  const { rows } = await tx.execute<{ items: DirectoryRow[]; total: number }>(sql`
    ${base}
    select coalesce((select jsonb_agg(page.row order by page.position) from
      (select to_jsonb(d) as row, row_number() over (order by ${sortKeys[filters.sort]} ${direction} nulls last, d.id) as position
       from filtered d order by ${sortKeys[filters.sort]} ${direction} nulls last, d.id limit ${limit} offset ${offset}) page), '[]') as items,
      (select count(*)::int from filtered) as total
  `);
  if (forExport && rows[0].total > 5_000) throw new BadRequestException("Narrow the filters to export up to 5,000 customers");
  return { ...rows[0], page: filters.page, pageSize: limit };
}

export function directoryCsv(items: DirectoryRow[]) {
  const headers = [...customerFields, ...directoryMetrics] as const;
  return [csvLine(headers), ...items.map((item) => csvLine(headers.map((key) => item[key])))].join("\r\n") + "\r\n";
}
