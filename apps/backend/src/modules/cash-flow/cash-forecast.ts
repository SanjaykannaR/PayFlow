import { daysBetween, disputeBalance } from "../analytics/receivables-summary.js";
import { datePlusDays } from "../invoices/invoice-input.js";
import { scenarios, type Assumptions, type Category, type Frequency, type Horizon, type Scenario } from "./cash-input.js";

export const cashForecastVersion = "cash-flow-v1";
export type Entry = { id: string; name: string; category: Category; amountPaise: bigint; dueOn: string; endsOn: string | null; frequency: Frequency };
export type Obligation = { id: string; name: string; category: Category; amountPaise: bigint; dueOn: string };
export type Invoice = { id: string; customerId: string; number: string; dueOn: string; expectedOn: string | null;
  balancePaise: string; disputed: boolean; disputedPaise?: string | null; historyDays: number | null };
export type PromiseFact = { id: string; customerId: string; dueOn: string; createdOn: string; recordedAtMs: number; amountPaise: string };
export type Receipt = { id: string; customerId: string; recordedAtMs: number; receivedOn: string; amountPaise: string };

const monthSteps = { monthly: 1, quarterly: 3, yearly: 12 };
function occurrenceAt(entry: Entry, index: number): string {
  if (entry.frequency === "once") return entry.dueOn;
  if (entry.frequency === "weekly") return datePlusDays(entry.dueOn, index * 7);
  const [year, month, day] = entry.dueOn.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + index * monthSteps[entry.frequency], 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

export function isOccurrence(entry: Entry, date: string) {
  if (date < entry.dueOn || (entry.endsOn && date > entry.endsOn)) return false;
  if (entry.frequency === "once") return date === entry.dueOn;
  if (entry.frequency === "weekly") return daysBetween(entry.dueOn, date) % 7 === 0;
  const [year, month] = date.split("-").map(Number);
  const [startYear, startMonth] = entry.dueOn.split("-").map(Number);
  const index = ((year - startYear) * 12 + month - startMonth) / monthSteps[entry.frequency];
  return Number.isInteger(index) && date === occurrenceAt(entry, index);
}

export function obligations(entries: Entry[], settled: Set<string>, end: string) {
  const open: Obligation[] = [];
  for (const entry of entries) {
    const until = entry.endsOn && entry.endsOn < end ? entry.endsOn : end;
    for (let index = 0; ; index++) {
      const dueOn = occurrenceAt(entry, index);
      if (dueOn > until) break;
      if (!settled.has(entry.id + ":" + dueOn)) {
        open.push({ id: entry.id, dueOn, name: entry.name, category: entry.category, amountPaise: entry.amountPaise });
      }
      if (entry.frequency === "once") break;
    }
  }
  return open.sort((left, right) => left.dueOn.localeCompare(right.dueOn) || left.id.localeCompare(right.id));
}

const orderDue = <T extends { dueOn: string; id: string }>(a: T, b: T) => a.dueOn.localeCompare(b.dueOn) || a.id.localeCompare(b.id);
const orderPosted = <T extends { recordedAtMs: number; id: string }>(a: T, b: T) =>
  a.recordedAtMs - b.recordedAtMs || a.id.localeCompare(b.id);
const min = (left: bigint, right: bigint) => left < right ? left : right;
const later = (left: string, right: string) => left > right ? left : right;
function groupByCustomer<T extends { customerId: string }>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const existing = grouped.get(row.customerId) ?? [];
    existing.push(row);
    grouped.set(row.customerId, existing);
  }
  return grouped;
}

export function allocatePromises(invoices: Invoice[], promises: PromiseFact[], receipts: Receipt[], today: string) {
  const remaining = new Map(invoices.map((invoice) => [invoice.id, BigInt(invoice.balancePaise)]));
  const entries: { invoiceId: string; dueOn: string; amountPaise: bigint }[] = [];
  const actual = groupByCustomer(receipts);
  const eligible = groupByCustomer(invoices.filter(({ disputed }) => !disputed));
  for (const [customer, list] of groupByCustomer(promises.filter(({ dueOn }) => dueOn >= today))) {
    const targets = eligible.get(customer)?.sort(orderDue) ?? [];
    const expected = list.sort(orderPosted).map((promise) => ({ ...promise, available: BigInt(promise.amountPaise) }));
    let oldest = 0;
    for (const receipt of (actual.get(customer) ?? []).sort(orderPosted)) {
      let paid = BigInt(receipt.amountPaise);
      while (paid > 0n && oldest < expected.length && expected[oldest].recordedAtMs < receipt.recordedAtMs &&
        expected[oldest].createdOn <= receipt.receivedOn) {
        const promise = expected[oldest];
        const applied = min(paid, promise.available);
        promise.available -= applied;
        paid -= applied;
        if (!promise.available) oldest++;
      }
    }
    let current = 0;
    for (const promise of expected.sort(orderDue)) {
      let amount = promise.available;
      while (amount > 0n && current < targets.length) {
        const invoice = targets[current];
        const capacity = remaining.get(invoice.id)!;
        const applied = min(amount, capacity);
        if (applied > 0n) entries.push({ invoiceId: invoice.id, dueOn: promise.dueOn, amountPaise: applied });
        remaining.set(invoice.id, capacity - applied);
        amount -= applied;
        if (capacity === applied) current++;
      }
    }
  }
  return { remaining, entries };
}

type ForecastInput = { today: string; days: Horizon; opening: bigint | null; assumptions: Assumptions; invoices: Invoice[];
  promises: PromiseFact[]; receipts: Receipt[]; entries: Obligation[]; dateOverrides?: Map<string, string> };

export function forecast(input: ForecastInput) {
  const { today, days, assumptions, opening, invoices, promises, receipts, entries, dateOverrides } = input;
  const end = datePlusDays(today, days);
  const exposure = (invoice: Invoice) => disputeBalance({ ...invoice, balancePaise: BigInt(invoice.balancePaise),
    disputedPaise: invoice.disputedPaise == null ? null : BigInt(invoice.disputedPaise) });
  const eligible = invoices.flatMap((invoice) => {
    const available = BigInt(invoice.balancePaise) - exposure(invoice);
    return available > 0n ? [{ ...invoice, balancePaise: String(available), disputed: false }] : [];
  });
  const allocation = allocatePromises(eligible, promises, receipts, today);
  const invoicesById = new Map(eligible.map((invoice) => [invoice.id, invoice]));
  const breakdown = new Map<Category, bigint>();
  const base = Array.from({ length: days + 1 }, () => ({ manual: 0n, outflow: 0n, invoice: 0n, promise: 0n }));
  const indexFor = (date: string) => Math.max(0, daysBetween(today, date));
  for (const entry of entries) {
    const index = indexFor(entry.dueOn);
    if (index > days) continue;
    if (entry.category === "income") base[index].manual += entry.amountPaise;
    else {
      base[index].outflow += entry.amountPaise;
      breakdown.set(entry.category, (breakdown.get(entry.category) ?? 0n) + entry.amountPaise);
    }
  }
  for (const promise of allocation.entries) {
    const date = dateOverrides?.get(promise.invoiceId) ?? promise.dueOn;
    const index = indexFor(date);
    if (index <= days) base[index].promise += promise.amountPaise;
  }
  const results = scenarios.map((scenario) => {
    const policy = assumptions[scenario];
    const flow = base.map((row) => ({ ...row }));
    let totalIncoming = 0n;
    let totalOutgoing = 0n;
    let lowest = opening;
    let balance = opening;
    const shortageDates: string[] = [];
    let invoicesPaise = 0n;
    let promisesPaise = 0n;
    let manualPaise = 0n;
    for (const [id, remainder] of allocation.remaining) {
      const invoice = invoicesById.get(id)!;
      const estimatedDate = datePlusDays(later(today, datePlusDays(invoice.dueOn, invoice.historyDays ?? 0)), policy.delayDays);
      const explicitDate = invoice.expectedOn && invoice.expectedOn >= today ? invoice.expectedOn : null;
      const index = indexFor(dateOverrides?.get(id) ?? explicitDate ?? estimatedDate);
      if (index <= days) flow[index].invoice += (remainder * BigInt(policy.rateBps) + 5000n) / 10_000n;
    }
    const trend = flow.map(({ manual, outflow, invoice, promise }, index) => {
      const date = datePlusDays(today, index);
      const inflow = manual + invoice + promise;
      totalIncoming += inflow;
      totalOutgoing += outflow;
      invoicesPaise += invoice;
      promisesPaise += promise;
      manualPaise += manual;
      if (balance !== null) {
        balance += inflow - outflow;
        lowest = min(lowest!, balance);
        if (balance < 0n) shortageDates.push(date);
      }
      return { date, inflowPaise: String(inflow), outflowPaise: String(outflow), balancePaise: balance === null ? null : String(balance) };
    });
    return { scenario, trend, incomingPaise: String(totalIncoming), outgoingPaise: String(totalOutgoing),
      closingPaise: balance === null ? null : String(balance), minimumPaise: lowest === null ? null : String(lowest),
      shortagePaise: lowest === null ? null : String(lowest < 0n ? -lowest : 0n), shortageDates,
      sources: { invoicesPaise: String(invoicesPaise), promisesPaise: String(promisesPaise), manualPaise: String(manualPaise) } };
  });
  const priorities = invoices.filter(({ dueOn, disputed }) => !disputed && dueOn < today).sort((a, b) => {
    const difference = BigInt(b.balancePaise) - BigInt(a.balancePaise);
    return difference ? (difference > 0n ? 1 : -1) : orderDue(a, b);
  }).slice(0, 8).map(({ id, number, dueOn, balancePaise, expectedOn }) => ({ id, number, dueOn, balancePaise, expectedOn }));
  const disputes = invoices.filter(({ disputed }) => disputed);
  return { version: cashForecastVersion, asOf: today, days, end, openingPaise: opening === null ? null : String(opening), assumptions,
    scenarios: Object.fromEntries(results.map((result) => [result.scenario, result])) as Record<Scenario, typeof results[number]>,
    expenseBreakdown: [...breakdown].map(([category, amountPaise]) => ({ category, amountPaise: String(amountPaise) })),
    obligations: entries.filter(({ dueOn }) => dueOn <= end).slice(0, 80).map((entry) => ({ ...entry, amountPaise: String(entry.amountPaise) })),
    priorities, disputedCount: disputes.length, disputedPaise: String(disputes.reduce((sum, invoice) => sum + exposure(invoice), 0n)) };
}
export type CashReport = ReturnType<typeof forecast>;
