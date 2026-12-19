import { activeDisputeStatusSql, sql } from "@payflow/db/queries";
import type { Transaction } from "../identity/tenant-access.js";
import { assessInvoiceRisk, daysBetween } from "../analytics/receivables-summary.js";
import type { profileInput } from "./customer-input.js";

export const profilePageSize = 20;
type ProfileTab = ReturnType<typeof profileInput>["tab"];
type Query = ReturnType<typeof sql>;

function invoiceSet(org: string, id: string) {
  return sql`with own_invoices as (
    select * from payflow.invoices where organization_id=${org} and customer_id=${id}
  )`;
}

function invoiceRows() {
  return sql`select i.id, i.number, i.due_date::text as "dueDate", i.status,
    (i.issued_at at time zone 'UTC')::date::text as "issuedOn", i.total_paise::text as "totalPaise",
    i.balance_paise::text as "balancePaise",
    exists(select 1 from payflow.disputes d where d.organization_id=i.organization_id
      and d.invoice_id=i.id and d.status in (${activeDisputeStatusSql})) as disputed
    from own_invoices i`;
}

function paymentRows(org: string, id: string) {
  return sql`select p.id,p.received_on::text as date,p.amount_paise::text as "amountPaise",
    count(distinct a.invoice_id)::int as "invoiceCount", min(a.invoice_id::text) as "invoiceId", r.payment_id is not null as reversed
    from payflow.payments p left join payflow.payment_allocations a
      on a.organization_id=p.organization_id and a.payment_id=p.id
    left join payflow.payment_actions r on r.organization_id=p.organization_id and r.payment_id=p.id and r.kind='reverse'
    where p.organization_id=${org} and p.customer_id=${id}
    group by p.id,p.received_on,p.amount_paise,r.payment_id`;
}

async function paged(tx: Transaction, base: Query, order: Query, page: number, prefix = sql``) {
  const { rows } = await tx.execute<{ items: Record<string, unknown>[]; total: number }>(sql`
    ${prefix}
    select coalesce((select jsonb_agg(p.item order by p.position) from
      (select to_jsonb(d) as item,row_number() over (order by ${order}) as position
      from (${base}) d order by ${order} limit ${profilePageSize} offset ${(page - 1) * profilePageSize}) p), '[]') as items,
      (select count(*)::int from (${base}) d) as total
  `);
  return rows[0];
}

export function summarizeCustomerFinances(rows: {
  invoiced: string; paid: string; outstanding: string; overdue: string; settled: number; onTime: number; daysLate: string;
  brokenPromises: number; lastPaymentDate: string | null;
}, creditLimit: bigint | null) {
  const round = (numerator: bigint, count: bigint) => (numerator + count / 2n) / count;
  const settled = BigInt(rows.settled);
  return {
    invoicedPaise: rows.invoiced, collectedPaise: rows.paid, outstandingPaise: rows.outstanding, overduePaise: rows.overdue,
    lastPaymentDate: rows.lastPaymentDate,
    settledInvoices: rows.settled,
    averageDelayHundredths: settled ? Number(round(BigInt(rows.daysLate) * 100n, settled)) : null,
    onTimeBps: settled ? Number(round(BigInt(rows.onTime) * 10_000n, settled)) : null,
    utilizationBps: creditLimit ? String(round(BigInt(rows.outstanding) * 10_000n, creditLimit)) : null,
    brokenPromises: rows.brokenPromises,
  };
}

async function finance(tx: Transaction, org: string, id: string, today: string, creditLimit: bigint | null) {
  const { rows } = await tx.execute<Parameters<typeof summarizeCustomerFinances>[0]>(sql`
    ${invoiceSet(org, id)}, receipts as (
      select i.id, sum(a.amount_paise) as received, max(a.applied_on) as final_receipt
      from own_invoices i
      join payflow.payment_allocation_ledger a on a.organization_id=i.organization_id
        and a.invoice_id=i.id and a.reversed_on is null
      group by i.id
    )
    select coalesce(sum(i.total_paise),0)::text as invoiced, (select coalesce(sum(amount_paise),0)::text from payflow.payment_cash_events
        where organization_id=${org} and customer_id=${id}) as paid,
      coalesce(sum(i.balance_paise),0)::text as outstanding,
      coalesce(sum(i.balance_paise) filter (where i.due_date < ${today}),0)::text as overdue,
      count(*) filter (where r.received >= i.total_paise)::int as settled,
      count(*) filter (where r.received >= i.total_paise and r.final_receipt <= i.due_date)::int as "onTime",
      coalesce(sum(greatest(0,r.final_receipt-i.due_date)) filter (where r.received >= i.total_paise),0)::text as "daysLate",
      max(r.final_receipt)::text as "lastPaymentDate",
      (select count(*)::int from payflow.payment_promises p where p.organization_id=${org} and p.customer_id=${id}
        and p.due_date < ${today} and (p.status='open' or (p.status='kept' and p.resolved_on > p.due_date))) as "brokenPromises"
    from own_invoices i left join receipts r on r.id=i.id where i.issued_at is not null
  `);
  return summarizeCustomerFinances(rows[0], creditLimit);
}

async function trends(tx: Transaction, org: string, id: string, today: string) {
  const { rows } = await tx.execute<{ month: string; invoicedPaise: string; collectedPaise: string }>(sql`
    ${invoiceSet(org, id)}, months as (
      select generate_series(date_trunc('month',${today}::date::timestamp)-interval '11 months',
        date_trunc('month',${today}::date::timestamp),interval '1 month') as month
    ), issued as (
      select date_trunc('month',issued_at at time zone 'UTC') as month,sum(total_paise) as amount
      from own_invoices where issued_at is not null and (issued_at at time zone 'UTC')::date <= ${today} group by 1
    ), collected as (
      select date_trunc('month',event_on::timestamp) as month,sum(amount_paise) as amount
      from payflow.payment_cash_events where organization_id=${org} and customer_id=${id} and event_on<=${today} group by 1
    )
    select to_char(m.month,'YYYY-MM') as month,coalesce(i.amount,0)::text as "invoicedPaise",
      coalesce(c.amount,0)::text as "collectedPaise"
    from months m left join issued i using(month) left join collected c using(month) order by m.month
  `);
  return rows;
}

async function overview(tx: Transaction, org: string, id: string, today: string, creditLimit: bigint | null, manager: boolean) {
  const summary = await finance(tx, org, id, today, creditLimit);
  const { rows: contacts } = await tx.execute(sql`select id,name,email,phone,role from payflow.customer_contacts
    where organization_id=${org} and customer_id=${id} order by lower(name),id`);
  const notes = manager ? (await tx.execute(sql`select n.id,n.body,n.created_at as "createdAt",u.name as actor
    from payflow.customer_notes n left join payflow."user" u on u.id=n.actor_id
    where n.organization_id=${org} and n.customer_id=${id} order by n.created_at desc,n.id limit 20`)).rows : [];
  return { summary, contacts, notes };
}

export async function profileContent(tx: Transaction, org: string, id: string,
  tab: ProfileTab, page: number, manager: boolean, creditLimit: bigint | null) {
  const today = new Date().toISOString().slice(0, 10);
  const prefix = invoiceSet(org, id);
  switch (tab) {
    case "overview": return overview(tx, org, id, today, creditLimit, manager);
    case "payment-behavior": return { summary: await finance(tx, org, id, today, creditLimit), trends: await trends(tx, org, id, today) };
    case "invoices": return paged(tx, invoiceRows(), sql`d."dueDate" desc,d.id`, page, prefix);
    case "payments": return paged(tx, paymentRows(org, id), sql`d.date desc,d.id`, page, prefix);
    case "risk-analysis": {
      const result = await paged(tx, sql`select * from (${invoiceRows()}) balances
        where status='issued' and "balancePaise"::numeric > 0`, sql`d."dueDate",d.id`, page, prefix);
      return { ...result, calculatedOn: today, version: "invoice-risk-v1", items: result.items.map((entry) =>
        ({ ...entry, ...assessInvoiceRisk(daysBetween(String(entry.dueDate), today), entry.disputed === true) })) };
    }
    case "communications":
      return paged(tx, sql`select rd.id,i.id as "invoiceId",i.number,rd.subject,rd.recipient,rd.created_at as date,
        coalesce(dl.status,case when ap.id is null or ap.invalidated_at is not null then 'draft' else 'approved' end) as status
        from own_invoices i join payflow.collection_runs r on r.organization_id=i.organization_id and r.invoice_id=i.id
        join payflow.reminder_drafts rd on rd.organization_id=r.organization_id and rd.run_id=r.id
        left join payflow.reminder_approvals ap on ap.organization_id=rd.organization_id and ap.draft_id=rd.id and ap.revision=rd.revision
        left join payflow.reminder_deliveries dl on dl.organization_id=ap.organization_id and dl.approval_id=ap.id
      `, sql`d.date desc,d.id`, page, prefix);
    case "payment-promises":
      return paged(tx, sql`select id,due_date::text as "dueDate",amount_paise::text as "amountPaise",note,
        resolved_on::text as "resolvedOn",case when status='open' and due_date < ${today} then 'broken' else status end as status
        from payflow.payment_promises where organization_id=${org} and customer_id=${id}`,
      sql`d."dueDate" desc,d.id`, page);
    case "disputes":
      return paged(tx, sql`select d.id,i.id as "invoiceId",i.number,d.reason,d.status,d.updated_at as date
        from own_invoices i join payflow.disputes d on d.organization_id=i.organization_id and d.invoice_id=i.id`,
      sql`d.date desc,d.id`, page, prefix);
    case "activity-timeline":
      return paged(tx, sql`select a.id,a.action,a.created_at as date,u.name as actor
        from payflow.audit_events a left join payflow."user" u on u.id=a.actor_id
        where a.organization_id=${org} and (
          (a.resource_id=${id} and a.action like 'customer.%') or
          (a.action like 'invoice.%' and a.resource_id in(select id from own_invoices)) or
          (a.action like 'payment.%' and a.resource_id in(select id from (${paymentRows(org, id)}) received)) or
          (a.action like 'dispute.%' and a.resource_id in(select d.id from payflow.disputes d join own_invoices i
            on d.organization_id=i.organization_id and d.invoice_id=i.id)) or
          (${manager} and a.action like 'collections.%' and a.resource_id in(
            select r.id from payflow.collection_runs r join own_invoices i on r.organization_id=i.organization_id and r.invoice_id=i.id
            union select d.id from payflow.reminder_drafts d join payflow.collection_runs r
              on d.organization_id=r.organization_id and d.run_id=r.id
              join own_invoices i on r.organization_id=i.organization_id and r.invoice_id=i.id
            union select l.id from payflow.reminder_deliveries l join payflow.reminder_approvals ap
              on l.organization_id=ap.organization_id and l.approval_id=ap.id
              join payflow.reminder_drafts d on ap.organization_id=d.organization_id and ap.draft_id=d.id
              join payflow.collection_runs r on d.organization_id=r.organization_id and d.run_id=r.id
              join own_invoices i on r.organization_id=i.organization_id and r.invoice_id=i.id
          ))) and (${manager} or a.action not in ('customer.note_added','customer.contact_changed'))
      `, sql`d.date desc,d.id`, page, prefix);
    case "documents":
      return paged(tx, sql`select d.id,d.invoice_id as "invoiceId",i.number,d.name,d.created_at as date
        from own_invoices i join payflow.invoice_documents d
          on d.organization_id=i.organization_id and d.invoice_id=i.id`, sql`d.date desc,d.id,d."invoiceId"`, page, prefix);
  }
}
