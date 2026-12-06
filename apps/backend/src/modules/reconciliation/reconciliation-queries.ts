import { sql } from "@payflow/db/queries";
import type { bankTransactions } from "@payflow/db/schema";
import type { Transaction } from "../identity/tenant-access.js";
import { page } from "../receivables/input.js";
import { rankMatches, type Candidate } from "./matching-engine.js";

export type BankTransaction = typeof bankTransactions.$inferSelect;

export function serializeTransaction(bank: BankTransaction) {
  return { id: bank.id, source: bank.source, postedOn: bank.postedOn, amountPaise: String(bank.amountPaise),
    reference: bank.reference, description: bank.description, status: bank.status, duplicateOf: bank.duplicateOf,
    paymentId: bank.paymentId, createdPayment: bank.createdPayment, importId: bank.importId, rowNumber: bank.rowNumber };
}

export function normalizedBankText(expression: ReturnType<typeof sql>) {
  return sql`trim(regexp_replace(lower(${expression}), '[^[:alnum:]]+', ' ', 'g'))`;
}

export function bankTextContains(needle: ReturnType<typeof sql>, normalizedHaystack = sql`b.narration`, minLength = 2) {
  const value = normalizedBankText(needle);
  return sql`(length(${value}) >= ${minLength} and strpos(${normalizedHaystack}, ' ' || ${value} || ' ') > 0)`;
}

const mentioned = bankTextContains;
const paymentReference = sql`(coalesce(lower(p.transaction_reference)=lower(b.reference),false) or
  coalesce(${mentioned(sql`p.transaction_reference`, sql`b.narration`, 4)},false))`;

const matchingPayments = sql`
  select p.id,p.customer_id,c.name,
    coalesce(p.transaction_reference,p.id::text) as label,p.amount_paise,
    ${paymentReference} as ref,
    (${mentioned(sql`c.name`)} or (c.company_name is not null and ${mentioned(sql`c.company_name`)})) as name_match,
    abs(p.received_on-b.posted_on) as distance, 'payment'::text as kind
  from payflow.payments p
  join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
  where p.organization_id=b.organization_id and p.amount_paise=b.amount_paise
    and (${paymentReference} or p.received_on between b.posted_on-7 and b.posted_on+7)
    and not exists(select 1 from payflow.payment_actions a where a.organization_id=p.organization_id and a.payment_id=p.id and a.kind='reverse')
    and not exists(select 1 from payflow.bank_transactions x where x.organization_id=p.organization_id and x.payment_id=p.id)
`;

const matchingInvoices = sql`
  select i.id,i.customer_id,c.name,i.number as label,i.balance_paise as amount_paise,
    ${mentioned(sql`i.number`)} as ref,
    (${mentioned(sql`c.name`)} or (c.company_name is not null and ${mentioned(sql`c.company_name`)})) as name_match,
    least(abs(i.due_date-b.posted_on),abs((i.issued_at at time zone 'UTC')::date-b.posted_on)) as distance, 'invoice'::text as kind
  from payflow.invoices i
  join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
  where i.organization_id=b.organization_id and i.status='issued' and i.balance_paise>0
    and (${mentioned(sql`i.number`)} or ${mentioned(sql`c.name`)}
      or (c.company_name is not null and ${mentioned(sql`c.company_name`)})
      or (i.balance_paise=b.amount_paise and (i.due_date between b.posted_on-7 and b.posted_on+7
         or (i.issued_at at time zone 'UTC')::date between b.posted_on-7 and b.posted_on+7)))
`;

export async function suggestionsFor(tx: Transaction, org: string, id?: string) {
  const { rows } = await tx.execute<{ id: string; amount: string; rejected: string[]; candidates: Candidate[] }>(sql`
    select b.id,b.amount_paise::text as amount,
      array(select e.suggestion_id from payflow.reconciliation_events e
        where e.organization_id=b.organization_id and e.transaction_id=b.id and e.kind='rejected') as rejected,
      coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'customerId',s.customer_id,'customer',s.name,
        'label',s.label,'amountPaise',s.amount_paise::text,'referenceMatch',s.ref,'nameMatch',coalesce(s.name_match,false),
        'dateDistance',s.distance,'kind',s.kind) order by s.ref desc,s.name_match desc nulls last,s.distance,s.id)
        from (
          (select * from (${matchingPayments}) p order by ref desc,name_match desc nulls last,distance,id limit 12)
          union all
          (select * from (${matchingInvoices}) i order by ref desc,name_match desc nulls last,distance,id limit 30)
        ) s), '[]'::jsonb) as candidates
    from (select x.*,' ' || ${normalizedBankText(sql`concat_ws(' ',x.reference,x.description)`)} || ' ' as narration
      from payflow.bank_transactions x where x.organization_id=${org} and x.status='unmatched' and x.amount_paise>0
      ${id ? sql`and x.id=${id}` : sql``}) b
  `);
  return rows.map((row) => ({ id: row.id, suggestions: rankMatches(BigInt(row.amount), row.candidates, new Set(row.rejected)) }));
}

export async function manualTargets(tx: Transaction, bank: BankTransaction, kind: "invoice" | "payment", query: string | undefined,
  limit: number, after?: string) {
  const org = bank.organizationId;
  const matches = (expression: ReturnType<typeof sql>) => query
    ? sql`and strpos(lower(concat_ws(' ',${expression})),lower(${query})) > 0` : sql``;
  const { rows } = await tx.execute<{ id: string; amountPaise: string; label: string; customer: string; customerId: string;
    date: string }>(kind === "invoice" ? sql`
      select i.id,i.balance_paise::text as "amountPaise",i.number as label,c.name as customer,c.id as "customerId",i.due_date::text as date
      from payflow.invoices i join payflow.customers c on c.organization_id=i.organization_id and c.id=i.customer_id
      where i.organization_id=${org} and i.status='issued' and i.balance_paise>0 ${after ? sql`and i.id>${after}` : sql``}
      ${matches(sql`i.number,c.name,c.company_name`)} order by i.id limit ${limit + 1}
    ` : sql`
      select p.id,p.amount_paise::text as "amountPaise",coalesce(p.transaction_reference,p.id::text) as label,
        c.name as customer,c.id as "customerId",p.received_on::text as date
      from payflow.payments p join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
      where p.organization_id=${org} and p.amount_paise=${String(bank.amountPaise)}::bigint
      and not exists(select 1 from payflow.payment_actions a where a.organization_id=p.organization_id and a.payment_id=p.id and a.kind='reverse')
      and not exists(select 1 from payflow.bank_transactions x where x.organization_id=p.organization_id and x.payment_id=p.id)
      ${after ? sql`and p.id>${after}` : sql``} ${matches(sql`p.transaction_reference,p.id,c.name,c.company_name`)}
      order by p.id limit ${limit + 1}
    `);
  return page(rows, limit);
}
