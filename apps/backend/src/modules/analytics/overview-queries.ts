import { and, eq, sql } from "@payflow/db/queries";
import { collectionRuns, invoices, member, reminderDrafts } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { eligibleReminderDrafts } from "../collections/reminders.service.js";
import { overviewPageSize, type Period } from "./overview-input.js";

export type InvoiceFact = {
  id: string; number: string; customerId: string; customer: string; dueDate: string;
  issuedOn: string; totalPaise: string; paid: string; previousPaid: string;
  latestReceipt: string | null; previousReceipt: string | null;
  disputed: boolean; previouslyDisputed: boolean;
  credit?: string; previousCredit?: string; closedOn?: string | null; status?: string;
};

export type FinancialTransaction = {
  id: string; invoiceId: string | null; date: string; label: string; customer: string | null;
  amountPaise: string; type: "payment" | "invoice";
};

export async function invoiceFacts(tx: Transaction, org: string, end: string, previousEnd: string) {
  const result = await tx.execute<InvoiceFact>(sql`
    with receipts as (
      select a.invoice_id,
        sum(a.amount_paise) as paid,
        coalesce(sum(a.amount_paise) filter (where p.received_on <= ${previousEnd}), 0) as previous_paid,
        max(p.received_on) as latest_receipt,
        max(p.received_on) filter (where p.received_on <= ${previousEnd}) as previous_receipt
      from payflow.payment_allocations a
      join payflow.payments p on p.organization_id = a.organization_id and p.id = a.payment_id
      where a.organization_id = ${org} and p.received_on <= ${end}
      group by a.invoice_id
    ), credits as (
      select invoice_id, sum(amount_paise) as credit,
        sum(amount_paise) filter (where created_at < ((${previousEnd}::date + 1)::timestamp at time zone 'UTC')) as previous_credit
      from payflow.invoice_credits where organization_id=${org}
        and created_at < ((${end}::date + 1)::timestamp at time zone 'UTC')
      group by invoice_id
    ), dispute_flags as (
      select d.invoice_id,
        bool_or(current_state.to_status in ('open','in_review')) as disputed,
        bool_or(previous_state.to_status in ('open','in_review')) as previously_disputed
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
      coalesce(cr.credit,0)::text as credit, coalesce(cr.previous_credit,0)::text as "previousCredit",
      (i.closed_at at time zone 'UTC')::date::text as "closedOn",i.status
    from payflow.invoices i
    join payflow.customers c on c.organization_id = i.organization_id and c.id = i.customer_id
    left join receipts r on r.invoice_id = i.id
    left join credits cr on cr.invoice_id = i.id
    left join dispute_flags d on d.invoice_id = i.id
    where i.organization_id = ${org} and i.issued_at is not null
      and i.issued_at < ((${end}::date + 1)::timestamp at time zone 'UTC')
  `);
  return result.rows;
}

export async function paymentRollup(tx: Transaction, org: string, period: Period, previous: Period) {
  const { rows } = await tx.execute<{ month: string; current: string; previous: string }>(sql`
    select to_char(p.received_on, 'YYYY-MM') as month,
      coalesce(sum(p.amount_paise) filter (where p.received_on >= ${period.from}), 0)::text as current,
      coalesce(sum(p.amount_paise) filter (where p.received_on <= ${previous.to}), 0)::text as previous
    from payflow.payments p
    where p.organization_id = ${org} and p.received_on between ${previous.from} and ${period.to}
    group by 1 order by 1
  `);
  return rows;
}

function paymentRows(org: string, period: Period, month?: string) {
  return sql`
    select p.id, linked.id as "invoiceId", p.received_on::text as date, 'Payment received' as label,
      linked.customer, p.amount_paise::text as "amountPaise", 'payment' as type
    from payflow.payments p
    left join lateral (
      select i.id, c.name as customer
      from payflow.payment_allocations a
      join payflow.invoices i on i.organization_id = a.organization_id and i.id = a.invoice_id
      join payflow.customers c on c.organization_id = i.organization_id and c.id = i.customer_id
      where a.organization_id = p.organization_id and a.payment_id = p.id
      order by i.id limit 1
    ) linked on true
    where p.organization_id = ${org} and p.received_on between ${period.from} and ${period.to}
      ${month ? sql`and to_char(p.received_on, 'YYYY-MM') = ${month}` : sql``}
  `;
}

export async function paymentDetail(tx: Transaction, org: string, period: Period, page: number, month?: string) {
  const total = await tx.execute<{ count: string }>(sql`
    select count(*)::text as count from payflow.payments p
    where p.organization_id = ${org} and p.received_on between ${period.from} and ${period.to}
      ${month ? sql`and to_char(p.received_on, 'YYYY-MM') = ${month}` : sql``}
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
    select i.id, i.id, (i.issued_at at time zone 'UTC')::date::text, i.number, c.name,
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
