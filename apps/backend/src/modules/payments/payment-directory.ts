import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { sql } from "@payflow/db/queries";
import type { Transaction } from "../identity/tenant-access.js";
import { page } from "../receivables/input.js";
import type { directoryInput } from "./payment-input.js";

type Filters = ReturnType<typeof directoryInput>;
export type PaymentRow = {
  id: string; organizationId: string; customerId: string; customer: string; receivedOn: string; amountPaise: string;
  method: string; transactionReference: string | null; recordedBy: string | null; recordedById: string | null;
  invoiceReferences: string[]; allocatedPaise?: string; appliedPaise: string; unallocatedPaise: string;
  status: string; createdAt: Date;
};

function directory(org: string, filters: Partial<Filters> = {}) {
  const { invoiceId, customerId, method, status, from, to, q } = filters;
  const pattern = q ? "%" + q.replace(/[\\%_]/g, "\\$&") + "%" : null;
  return sql`with directory as (
    select p.id,p.organization_id as "organizationId",p.customer_id as "customerId",c.name as customer,
      p.received_on::text as "receivedOn",p.amount_paise::text as "amountPaise",p.method,
      p.transaction_reference as "transactionReference",u.name as "recordedBy",p.recorded_by as "recordedById",
      p.created_at as "createdAt",coalesce(a.refs,array[]::text[]) as "invoiceReferences",
      case when r.payment_id is not null then 'reversed' when a.total is null then 'unallocated'
        when a.total=p.amount_paise then 'allocated' else 'partially_allocated' end as status,
      case when r.payment_id is not null then '0' else coalesce(a.total,0)::text end as "appliedPaise",
      case when r.payment_id is not null then '0' else (p.amount_paise-coalesce(a.total,0))::text end as "unallocatedPaise"
      ${invoiceId ? sql`,a.invoice_amount::text as "allocatedPaise"` : sql``}
    from payflow.payments p
    join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
    left join payflow."user" u on u.id=p.recorded_by
    left join payflow.payment_actions r on r.organization_id=p.organization_id and r.payment_id=p.id and r.kind='reverse'
    left join lateral (
      select sum(a.amount_paise) as total, array_agg(distinct i.number::text order by i.number::text) as refs
        ${invoiceId ? sql`,sum(a.amount_paise) filter (where a.invoice_id=${invoiceId}) as invoice_amount` : sql``}
      from payflow.payment_allocations a
      join payflow.invoices i on i.organization_id=a.organization_id and i.id=a.invoice_id
      where a.organization_id=p.organization_id and a.payment_id=p.id
    ) a on true
    where p.organization_id=${org}
      ${invoiceId ? sql`and a.invoice_amount is not null` : sql``}
      ${customerId ? sql`and p.customer_id=${customerId}` : sql``}
      ${method ? sql`and p.method=${method}` : sql``}
      ${from ? sql`and p.received_on>=${from}` : sql``}
      ${to ? sql`and p.received_on<=${to}` : sql``}
      ${pattern ? sql`and (p.id::text ilike ${pattern} or c.name ilike ${pattern}
        or p.transaction_reference ilike ${pattern} or exists(select from unnest(a.refs) ref where ref ilike ${pattern}))` : sql``}
  ), filtered as (select * from directory ${status ? sql`where status=${status}` : sql``})`;
}

const ordering = {
  id: sql`id`, newest: sql`"receivedOn" desc,id`, oldest: sql`"receivedOn",id`,
  amount_desc: sql`"amountPaise"::bigint desc,id`, amount_asc: sql`"amountPaise"::bigint,id`,
};

export async function paymentDirectory(tx: Transaction, org: string, filters: Filters, exporting = false) {
  const limit = exporting ? 10_000 : filters.limit;
  const order = ordering[filters.sort];
  const cursor = filters.after;
  const base = directory(org, filters);
  const { rows } = await tx.execute<PaymentRow>(sql`${base}, ranked as (
    select *,row_number() over (order by ${order}) as position from filtered
  ) select * from ranked where position > ${cursor
    ? sql`coalesce((select position from ranked where id=${cursor}),0)` : sql`0`}
    order by position limit ${limit + 1}`);
  if (exporting && rows.length > limit) throw new BadRequestException("Narrow the filters to export up to 10,000 payments");
  const items = rows.map((row) => { const { position: _, ...item } = row as PaymentRow & { position: string }; return item; });
  return page(items, limit);
}

export async function paymentDetail(tx: Transaction, org: string, id: string) {
  const { rows: [payment] } = await tx.execute<PaymentRow>(sql`${directory(org)} select * from filtered where id=${id}`);
  if (!payment) throw new NotFoundException("Payment not found");
  const { rows: allocations } = await tx.execute<{
    invoiceId: string; invoiceNumber: string; amountPaise: string; appliedOn: string;
  }>(sql`select a.invoice_id as "invoiceId",i.number as "invoiceNumber",a.amount_paise::text as "amountPaise",
    a.applied_on::text as "appliedOn" from payflow.payment_allocation_ledger a
    join payflow.invoices i on i.organization_id=a.organization_id and i.id=a.invoice_id
    where a.organization_id=${org} and a.payment_id=${id} order by a.invoice_id,a.applied_on,a.id`);
  const { rows: [reversal] } = await tx.execute<{ reason: string; actorId: string; actor: string | null; createdAt: Date }>(
    sql`select r.reason,r.actor_id as "actorId",u.name as actor,r.created_at as "createdAt"
      from payflow.payment_actions r left join payflow."user" u on u.id=r.actor_id
      where r.organization_id=${org} and r.payment_id=${id} and r.kind='reverse'`);
  const { rows: evidence } = await tx.execute<{ id: string; name: string; mediaType: string; size: number; createdAt: Date }>(
    sql`select id,name,media_type as "mediaType",size,created_at as "createdAt" from payflow.payment_evidence
      where organization_id=${org} and payment_id=${id} order by created_at,id`);
  const { rows: [organization] } = await tx.execute<{ name: string }>(
    sql`select name from payflow.organizations where id=${org}`);
  return { ...payment, organization: organization.name, allocations, evidence, reversal: reversal ?? null };
}

export async function paymentDashboard(tx: Transaction, org: string) {
  const today = new Date().toISOString().slice(0, 10);
  const { rows: [summary] } = await tx.execute<{
    totalPaise: string; thisMonthPaise: string; unallocatedPaise: string; partialInvoices: number;
  }>(sql`${directory(org)}, cash as (
    select coalesce(sum(amount_paise),0)::text as "totalPaise",
      coalesce(sum(amount_paise) filter (where event_on>=date_trunc('month',${today}::date::timestamp)::date),0)::text as "thisMonthPaise"
    from payflow.payment_cash_events where organization_id=${org} and event_on<=${today}
  ) select cash.*, (select coalesce(sum("unallocatedPaise"::bigint),0)::text from directory) as "unallocatedPaise",
    (select count(*)::int from payflow.invoices i where i.organization_id=${org} and i.status='issued' and i.balance_paise>0
      and exists(select 1 from payflow.payment_allocation_ledger a where a.organization_id=i.organization_id
        and a.invoice_id=i.id and a.reversed_on is null)) as "partialInvoices" from cash`);
  const { rows: methods } = await tx.execute<{ method: string; amountPaise: string; count: number }>(
    sql`select method,sum(amount_paise)::text as "amountPaise",count(*)::int as count from payflow.payments p
      where organization_id=${org} and received_on<=${today}
      and not exists(select 1 from payflow.payment_actions r where r.organization_id=p.organization_id
        and r.payment_id=p.id and r.kind='reverse') group by method order by method`);
  const { rows: months } = await tx.execute<{ month: string; amountPaise: string }>(
    sql`with months as (select generate_series(date_trunc('month',${today}::date::timestamp)-interval '11 months',
      date_trunc('month',${today}::date::timestamp),interval '1 month') as month),
    cash as (select date_trunc('month',event_on::timestamp) as month,sum(amount_paise) as total from payflow.payment_cash_events
      where organization_id=${org} and event_on<=${today} group by 1)
    select to_char(month,'YYYY-MM') as month,coalesce(total,0)::text as "amountPaise" from months left join cash using(month)
    order by months.month`);
  if (!summary) throw new ConflictException("Payments summary unavailable");
  return { ...summary, methods, months };
}
