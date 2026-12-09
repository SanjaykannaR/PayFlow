import { BadRequestException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, eq, sql } from "@payflow/db/queries";
import { cashSettings } from "@payflow/db/schema";
import { disputeBalance } from "../analytics/receivables-summary.js";
import { datePlusDays } from "../invoices/invoice-input.js";
import type { Transaction } from "../identity/tenant-access.js";
import { forecast, obligations, type Entry, type Invoice, type PromiseFact, type Receipt } from "./cash-forecast.js";
import { defaultAssumptions, scenarios, type Assumptions, type Horizon, type Simulation } from "./cash-input.js";

export async function postedNet(tx: Transaction, org: string, today: string) {
  const { rows: [value] } = await tx.execute<{ net: string }>(sql`
    select (
      coalesce((select sum(p.amount_paise) from payflow.payments p
        where p.organization_id=${org} and p.received_on<=${today}::date and not exists(
          select 1 from payflow.payment_actions a where a.organization_id=p.organization_id and a.payment_id=p.id and a.kind='reverse')),0)
      + coalesce((select sum(case when category='income' then amount_paise else -amount_paise end)
        from payflow.cash_occurrences where organization_id=${org} and state='settled' and settled_on<=${today}::date),0)
    )::text as net`);
  return BigInt(value.net);
}

async function invoiceFacts(tx: Transaction, org: string, today: string) {
  return (await tx.execute<Invoice>(sql`
    with open as materialized (
      select i.id,i.customer_id,i.number,i.due_date,i.balance_paise,
        exists(select 1 from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
          and d.status in (${activeDisputeStatusSql})) as disputed,
        (select d.amount_paise from payflow.disputes d where d.organization_id=i.organization_id and d.invoice_id=i.id
          and d.status in (${activeDisputeStatusSql})) as contested
      from payflow.invoices i where i.organization_id=${org} and i.status='issued' and i.balance_paise>0
    ), relevant as (select distinct customer_id from open), settled as (
      select i.customer_id,i.due_date,max(p.applied_on) as paid_on
      from payflow.invoices i join relevant c on c.customer_id=i.customer_id
      join payflow.payment_allocation_ledger p on p.organization_id=i.organization_id and p.invoice_id=i.id
        and p.reversed_on is null and p.applied_on<=${today}::date
      where i.organization_id=${org} and i.status in ('issued','written_off')
        and i.balance_paise=0
      group by i.customer_id,i.id,i.due_date,i.total_paise
      having sum(p.amount_paise)>=i.total_paise and max(p.applied_on)>${today}::date-365
    ), history as (
      select customer_id,least(45,round(avg(greatest(0,paid_on-due_date))))::int as delay
      from settled group by customer_id
    )
    select o.id,o.customer_id as "customerId",o.number,o.due_date::text as "dueOn",
      d.expected_on::text as "expectedOn",o.balance_paise::text as "balancePaise",o.disputed,o.contested::text as "disputedPaise",h.delay as "historyDays"
    from open o left join history h on h.customer_id=o.customer_id
    left join payflow.cash_invoice_dates d on d.organization_id=${org} and d.invoice_id=o.id
    order by o.due_date,o.id`)).rows;
}

export async function cashProjection(tx: Transaction, org: string, today: string, days: Horizon, simulate?: Simulation,
  persisted?: typeof cashSettings.$inferSelect) {
  const [settings] = persisted ? [persisted] : await tx.select().from(cashSettings).where(eq(cashSettings.organizationId, org));
  const end = datePlusDays(today, days);
  const opening = settings?.openingPaise == null ? null
    : BigInt(settings.openingPaise) + await postedNet(tx, org, today) - BigInt(settings.baselineNetPaise!);
  const storedAssumptions = settings?.assumptions as Assumptions | undefined | null;
  const configured = storedAssumptions ?? defaultAssumptions;
  const assumptions = simulate?.assumptions ?? configured;
  const invoices = await invoiceFacts(tx, org, today);
  const candidates = invoices.flatMap(({ id, number, dueOn, expectedOn, balancePaise, historyDays, disputed, disputedPaise }) => {
    const balance = BigInt(balancePaise);
    const remainder = balance - disputeBalance({ balancePaise: balance, disputed,
      disputedPaise: disputedPaise == null ? null : BigInt(disputedPaise) });
    return remainder > 0n ? [{ id, number, dueOn, expectedOn, balancePaise: String(remainder), historyDays }] : [];
  });
  const { rows: promises } = await tx.execute<PromiseFact>(sql`select p.id,p.customer_id as "customerId",p.due_date::text as "dueOn",
    (p.created_at at time zone 'Asia/Kolkata')::date::text as "createdOn",
    (extract(epoch from p.created_at)*1000)::float8 as "recordedAtMs",p.amount_paise::text as "amountPaise"
    from payflow.payment_promises p join payflow.customers c on c.organization_id=p.organization_id and c.id=p.customer_id
    where p.organization_id=${org} and p.status='open' and p.due_date>=${today}::date and c.archived_at is null`);
  const receipts = promises.length ? (await tx.execute<Receipt>(sql`
    with relevant as (select customer_id,min(created_at) as first_at from payflow.payment_promises
      where organization_id=${org} and status='open' and due_date>=${today}::date group by customer_id)
    select p.id,p.customer_id as "customerId",(extract(epoch from p.created_at)*1000)::float8 as "recordedAtMs",
      p.received_on::text as "receivedOn",
      p.amount_paise::text as "amountPaise"
    from payflow.payments p join relevant r on r.customer_id=p.customer_id and p.created_at>r.first_at
    where p.organization_id=${org} and p.received_on<=${today}::date and not exists(
      select 1 from payflow.payment_actions a where a.organization_id=p.organization_id and a.payment_id=p.id and a.kind='reverse')`)).rows : [];
  const entries = (await tx.execute<Omit<Entry, "amountPaise"> & { amountPaise: string }>(sql`
    select e.id,e.name,e.category,e.amount_paise::text as "amountPaise",e.due_on::text as "dueOn",
      e.ends_on::text as "endsOn",e.frequency
    from payflow.cash_entries e where e.organization_id=${org} and e.due_on<=${end}::date`)).rows
    .map((entry) => ({ ...entry, amountPaise: BigInt(entry.amountPaise) }));
  const terminal = (await tx.execute<{ key: string }>(sql`
    select entry_id || ':' || due_on::text as key from payflow.cash_occurrences
      where organization_id=${org} and due_on<=${end}::date`)).rows;
  const open = obligations(entries, new Set(terminal.map(({ key }) => key)), end);
  const facts = { today, days, opening, invoices, promises, receipts };
  const baseline = simulate ? forecast({ ...facts, assumptions: configured, entries: open }) : null;
  const dateOverrides = new Map(simulate?.invoiceDates.map(({ invoiceId, date }) => [invoiceId, date]));
  if (simulate) {
    const eligible = new Set(candidates.map(({ id }) => id));
    if ([...dateOverrides.keys()].some((id) => !eligible.has(id))) throw new NotFoundException("An eligible invoice was not found");
    if ([...dateOverrides.values()].some((date) => date < today || date > datePlusDays(today, 365))) {
      throw new BadRequestException("Use expected dates from today through the next year");
    }
    const expenseIndex = new Map(open.filter(({ category }) => category !== "income").map((entry) => [entry.id + ":" + entry.dueOn, entry]));
    for (const change of simulate.expenseChanges) {
      const entry = expenseIndex.get(change.entryId + ":" + change.dueOn);
      if (!entry) throw new NotFoundException("An outstanding expense occurrence was not found within the horizon");
      entry.amountPaise = change.amountPaise;
    }
    for (const [index, extra] of simulate.extraExpenses.entries()) {
      if (extra.date < today || extra.date > end) throw new BadRequestException("Add temporary expenses within the forecast period");
      open.push({ id: "temporary-" + index, name: extra.title, category: "other", amountPaise: extra.amountPaise, dueOn: extra.date });
    }
    open.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id));
  }
  const report = forecast({ ...facts, assumptions,
    entries: open.filter(({ amountPaise }) => amountPaise > 0n), dateOverrides });
  return {
    ...report, settingsVersion: settings?.version ?? 0, confirmedAt: settings?.confirmedAt ?? null,
    ...(baseline ? { baselineClosingPaise: Object.fromEntries(scenarios.map((key) => [key, baseline.scenarios[key].closingPaise])) } : {}),
    confirmedBalancePaise: settings?.openingPaise ?? null,
    candidates: candidates.slice(0, 150),
  };
}

export async function sevenDayCash(tx: Transaction, org: string, today: string) {
  const [settings] = await tx.select().from(cashSettings).where(eq(cashSettings.organizationId, org));
  if (settings?.openingPaise == null) return null;
  return (await cashProjection(tx, org, today, 7, undefined, settings)).scenarios.expected;
}

export async function hasConfirmedCash(tx: Transaction, org: string) {
  const [settings] = await tx.select({ confirmedAt: cashSettings.confirmedAt }).from(cashSettings).where(eq(cashSettings.organizationId, org));
  return !!settings?.confirmedAt;
}
