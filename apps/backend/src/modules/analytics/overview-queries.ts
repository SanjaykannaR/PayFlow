import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { collectionRuns, invoices, member, reminderDrafts } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { eligibleReminderDrafts } from "../collections/reminders.service.js";
import { overviewPageSize, type Period } from "./overview-input.js";

export type InvoiceFact = {
  id: string; number: string; customerId: string; customer: string; dueDate: string;
  issuedOn: string; totalPaise: string; paid: string; previousPaid: string;
  latestReceipt: string | null; previousReceipt: string | null;
  disputed: boolean; previouslyDisputed: boolean;
  disputedPaise?: string | null; previouslyDisputedPaise?: string | null;
  credit?: string; previousCredit?: string; writeOff?: string; previousWriteOff?: string; closedOn?: string | null; status?: string;
};

export type FinancialTransaction = {
  id: string; invoiceId: string | null; date: string; label: string; customer: string | null;
  amountPaise: string; type: "payment" | "invoice";
};

export async function invoiceFacts(tx: Transaction, org: string, end: string, previousEnd: string) {
  return (await tx.execute<InvoiceFact>(invoiceFactQuery(org, end, previousEnd))).rows;
}

export function invoiceFactQuery(org: string, end: string, previousEnd = end) {
  return sql`
    with receipts as (
      select a.invoice_id,
        coalesce(sum(a.amount_paise) filter (where a.reversed_on is null or a.reversed_on > ${end}),0) as paid,
        coalesce(sum(a.amount_paise) filter (where a.applied_on <= ${previousEnd}
          and (a.reversed_on is null or a.reversed_on > ${previousEnd})),0) as previous_paid,
        max(a.applied_on) filter (where a.reversed_on is null or a.reversed_on > ${end}) as latest_receipt,
        max(a.applied_on) filter (where a.applied_on <= ${previousEnd}
          and (a.reversed_on is null or a.reversed_on > ${previousEnd})) as previous_receipt
      from payflow.payment_allocation_ledger a
      where a.organization_id = ${org} and a.applied_on <= ${end}
      group by a.invoice_id
    ), credits as (
      select invoice_id, sum(amount_paise) as credit,
        sum(amount_paise) filter (where created_at < ((${previousEnd}::date + 1)::timestamp at time zone 'UTC')) as previous_credit
      from payflow.invoice_credits where organization_id=${org}
        and created_at < ((${end}::date + 1)::timestamp at time zone 'UTC')
      group by invoice_id
    ), write_offs as (
      select resource_id as invoice_id,sum((metadata->>'amountPaise')::numeric) as total,
        sum((metadata->>'amountPaise')::numeric) filter (where created_at < ((${previousEnd}::date + 1)::timestamp at time zone 'UTC')) as previous_total
      from payflow.audit_events where organization_id=${org} and action='invoice.written_off'
        and created_at < ((${end}::date + 1)::timestamp at time zone 'UTC') group by resource_id
    ), dispute_flags as (
      select d.invoice_id,
        bool_or(current_state.to_status in (${activeDisputeStatusSql})) as disputed,
        bool_or(previous_state.to_status in (${activeDisputeStatusSql})) as previously_disputed,
        max(d.amount_paise) filter(where current_state.to_status in (${activeDisputeStatusSql})) as contested,
        max(d.amount_paise) filter(where previous_state.to_status in (${activeDisputeStatusSql})) as previous_contested
      from payflow.disputes d
      left join lateral (
        select h.to_status from payflow.dispute_history h
        where h.organization_id = d.organization_id and h.dispute_id = d.id
          and h.created_at < ((${end}::date + 1)::timestamp at time zone 'UTC')
        order by h.sequence desc limit 1
      ) current_state on true
      left join lateral (
        select h.to_status from payflow.dispute_history h
        where h.organization_id = d.organization_id and h.dispute_id = d.id
          and h.created_at < ((${previousEnd}::date + 1)::timestamp at time zone 'UTC')
        order by h.sequence desc limit 1
      ) previous_state on true
      where d.organization_id = ${org}
      group by d.invoice_id
    )
    select i.id, i.number, c.id as "customerId", c.name as customer, i.due_date::text as "dueDate",
      (i.issued_at at time zone 'UTC')::date::text as "issuedOn", i.total_paise::text as "totalPaise",
      coalesce(r.paid, 0)::text as paid, coalesce(r.previous_paid, 0)::text as "previousPaid",
      r.latest_receipt::text as "latestReceipt", r.previous_receipt::text as "previousReceipt",
      coalesce(d.disputed, false) as disputed, coalesce(d.previously_disputed, false) as "previouslyDisputed",
      d.contested::text as "disputedPaise",d.previous_contested::text as "previouslyDisputedPaise",
      coalesce(cr.credit,0)::text as credit, coalesce(cr.previous_credit,0)::text as "previousCredit",
      coalesce(w.total,0)::text as "writeOff",coalesce(w.previous_total,0)::text as "previousWriteOff",
      (i.closed_at at time zone 'UTC')::date::text as "closedOn",i.status
    from payflow.invoices i
    join payflow.customers c on c.organization_id = i.organization_id and c.id = i.customer_id
    left join receipts r on r.invoice_id = i.id
    left join credits cr on cr.invoice_id = i.id
    left join write_offs w on w.invoice_id = i.id
    left join dispute_flags d on d.invoice_id = i.id
    where i.organization_id = ${org} and i.issued_at is not null
      and i.issued_at < ((${end}::date + 1)::timestamp at time zone 'UTC')
  `;
}

export async function paymentRollup(tx: Transaction, org: string, period: Period, previous: Period) {
  const { rows } = await tx.execute<{ month: string; current: string; previous: string }>(sql`
    select to_char(p.event_on, 'YYYY-MM') as month,
      coalesce(sum(p.amount_paise) filter (where p.event_on >= ${period.from}), 0)::text as current,
      coalesce(sum(p.amount_paise) filter (where p.event_on <= ${previous.to}), 0)::text as previous
    from payflow.payment_cash_events p
    where p.organization_id = ${org} and p.event_on between ${previous.from} and ${period.to}
    group by 1 order by 1
  `);
  return rows;
}

function paymentRows(org: string, period: Period, month?: string) {
  return sql`
    select case when p.reversal then p.id::text || '-reversal' else p.id::text end as id,
      linked.id as "invoiceId", p.event_on::text as date,
      case when p.reversal then 'Payment reversed' else 'Payment received' end as label,
      c.name as customer, p.amount_paise::text as "amountPaise", 'payment' as type
    from payflow.payment_cash_events p
    join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
    left join lateral (
      select i.id
      from payflow.payment_allocations a
      join payflow.invoices i on i.organization_id = a.organization_id and i.id = a.invoice_id
      where a.organization_id = p.organization_id and a.payment_id = p.id
      order by i.id limit 1
    ) linked on true
    where p.organization_id = ${org} and p.event_on between ${period.from} and ${period.to}
      ${month ? sql`and to_char(p.event_on, 'YYYY-MM') = ${month}` : sql``}
  `;
}

export async function paymentDetail(tx: Transaction, org: string, period: Period, page: number, month?: string) {
  const total = await tx.execute<{ count: string }>(sql`
    select count(*)::text as count from payflow.payment_cash_events p
    where p.organization_id = ${org} and p.event_on between ${period.from} and ${period.to}
      ${month ? sql`and to_char(p.event_on, 'YYYY-MM') = ${month}` : sql``}
  `);
  const result = await tx.execute<FinancialTransaction>(sql`
    ${paymentRows(org, period, month)}
    order by date desc, id limit ${overviewPageSize} offset ${(page - 1) * overviewPageSize}
  `);
  return { total: Number(total.rows[0].count), items: result.rows };
}

export async function recentTransactions(tx: Transaction, org: string, period: Period) {
  const result = await tx.execute<FinancialTransaction>(sql`
    ${paymentRows(org, period)}
    union all
    select i.id::text, i.id, (i.issued_at at time zone 'UTC')::date::text, i.number, c.name,
      i.total_paise::text, 'invoice'
    from payflow.invoices i
    join payflow.customers c on c.organization_id = i.organization_id and c.id = i.customer_id
    where i.organization_id = ${org} and i.issued_at is not null
      and i.issued_at >= (${period.from}::date::timestamp at time zone 'UTC')
      and i.issued_at < ((${period.to}::date + 1)::timestamp at time zone 'UTC')
    order by date desc, type, id limit 8
  `);
  return result.rows;
}

export async function overviewOperations(tx: Transaction, org: string, actor: string, period: Period) {
  const [membership] = await tx.select({ role: member.role }).from(member)
    .where(and(eq(member.organizationId, org), eq(member.userId, actor)));
  if (!membership?.role.split(",").some((role) => role === "admin" || role === "owner")) return null;
  const periodEnd = sql`least(statement_timestamp(), ((${period.to}::date + 1)::timestamp at time zone 'UTC'))`;
  const runs = await tx.select({
    id: collectionRuns.id, invoiceId: invoices.id, number: invoices.number, date: collectionRuns.createdAt,
    status: sql<"drafted" | "failed" | "running">`case
      when ${reminderDrafts.createdAt} < ${periodEnd} then 'drafted'
      when ${collectionRuns.finishedAt} < ${periodEnd} or ${collectionRuns.expiresAt} < ${periodEnd} then 'failed'
      else 'running' end`,
  }).from(collectionRuns)
    .innerJoin(invoices, and(eq(invoices.organizationId, collectionRuns.organizationId), eq(invoices.id, collectionRuns.invoiceId)))
    .leftJoin(reminderDrafts, and(eq(reminderDrafts.organizationId, collectionRuns.organizationId), eq(reminderDrafts.runId, collectionRuns.id)))
    .where(and(eq(collectionRuns.organizationId, org),
      sql`${collectionRuns.createdAt} >= (${period.from}::date::timestamp at time zone 'UTC')`,
      sql`${collectionRuns.createdAt} < ${periodEnd}`))
    .orderBy(sql`${collectionRuns.createdAt} desc`, collectionRuns.id).limit(6);
  const drafts = eligibleReminderDrafts(tx, org);
  const approvals = await tx.select({
    id: drafts.id, invoiceId: drafts.invoiceId, number: drafts.number, date: drafts.date,
    total: sql<number>`count(*) over ()`.mapWith(Number),
  }).from(drafts).orderBy(sql`${drafts.date} asc`, drafts.id).limit(5);
  return { runs, pendingApprovals: approvals[0]?.total ?? 0,
    approvals: approvals.map(({ id, invoiceId, number, date }) => ({ id, invoiceId, number, date })) };
}
