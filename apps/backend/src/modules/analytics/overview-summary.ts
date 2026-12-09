import { overviewPageSize, forecastDays, type OverviewView, type Period } from "./overview-input.js";
import type { InvoiceFact } from "./overview-queries.js";
import { agingBucket, assessInvoiceRisk, daysBetween, disputeBalance, expectedReceiptIn, summarizeReceivables } from "./receivables-summary.js";

type Position = ReturnType<typeof assessInvoiceRisk> & {
  id: string; number: string; customerId: string; customer: string;
  dueDate: string; dueIn: number; balancePaise: bigint; disputed: boolean; disputedPaise: bigint | null;
};

export type OverviewRow = {
  id: string; invoiceId: string | null; label: string; customer: string | null;
  date: string; amountPaise: string; note?: string; paidPaise?: string; paymentDays?: number;
};

function closingPositions(facts: InvoiceFact[], end: string, previous = false) {
  return facts.flatMap((invoice): Position[] => {
    const { id, number, customer, customerId, dueDate } = invoice;
    const balancePaise = BigInt(invoice.totalPaise) - BigInt(previous ? invoice.previousPaid : invoice.paid)
      - BigInt((previous ? invoice.previousCredit : invoice.credit) ?? "0")
      - BigInt((previous ? invoice.previousWriteOff : invoice.writeOff) ?? "0");
    if (invoice.issuedOn > end || (invoice.status === "cancelled" && invoice.closedOn && invoice.closedOn <= end) || balancePaise <= 0n) return [];
    const dueIn = daysBetween(end, dueDate);
    const disputed = previous ? invoice.previouslyDisputed : invoice.disputed;
    const claim = previous ? invoice.previouslyDisputedPaise : invoice.disputedPaise;
    return [{ id, number, customerId, customer, dueDate, dueIn, balancePaise, disputed,
      disputedPaise: claim == null ? null : BigInt(claim), ...assessInvoiceRisk(-dueIn, disputed) }];
  });
}

function highestRiskByCustomer(positions: Position[]) {
  const ranked = new Map<string, Position>();
  for (const invoice of positions) {
    const current = ranked.get(invoice.customerId);
    if (!current || invoice.score > current.score || (invoice.score === current.score && invoice.id < current.id)) {
      ranked.set(invoice.customerId, invoice);
    }
  }
  return [...ranked.values()];
}

export function withinPeriod(date: string, period: Period) {
  return date >= period.from && date <= period.to;
}

function daysToPayment(invoice: InvoiceFact, period: Period, previous: boolean) {
  const paid = previous ? invoice.previousPaid : invoice.paid;
  const receipt = previous ? invoice.previousReceipt : invoice.latestReceipt;
  if (!receipt || invoice.issuedOn > period.to || !withinPeriod(receipt, period) || BigInt(paid) < BigInt(invoice.totalPaise)) {
    return null;
  }
  return Math.max(0, daysBetween(invoice.issuedOn, receipt));
}

function ratioHundredths(numerator: bigint, denominator: bigint) {
  return denominator ? Number((numerator * 100n + denominator / 2n) / denominator) : null;
}

export function overviewKpis(facts: InvoiceFact[], period: Period, collected: bigint, previous = false) {
  const positions = closingPositions(facts, period.to, previous);
  const snapshot = summarizeReceivables(positions, period.to, forecastDays);
  let due = 0n;
  let paid = 0n;
  let paymentDays = 0n;
  let settled = 0n;
  for (const invoice of facts) {
    if (invoiceInDueCohort(invoice, period)) {
      due += BigInt(invoice.totalPaise) - BigInt((previous ? invoice.previousCredit : invoice.credit) ?? "0");
      paid += BigInt(previous ? invoice.previousPaid : invoice.paid);
    }
    const days = daysToPayment(invoice, period, previous);
    if (days !== null) {
      paymentDays += BigInt(days);
      settled++;
    }
  }
  const risk = highestRiskByCustomer(positions);
  const highRisk = risk.filter(({ level }) => level === "High").length;
  return {
    snapshot, positions, risk,
    metrics: {
      ...snapshot.totals, collected: String(collected), highRisk,
      efficiencyBps: ratioHundredths(paid * 100n, due),
      paymentDaysHundredths: ratioHundredths(paymentDays, settled),
    },
  };
}

function invoiceInDueCohort(invoice: InvoiceFact, period: Period) {
  return invoice.issuedOn <= period.to && withinPeriod(invoice.dueDate, period) &&
    !(invoice.status === "cancelled" && invoice.closedOn && invoice.closedOn <= period.to);
}

function balanceOrder(a: bigint, b: bigint) {
  return a === b ? 0 : a > b ? -1 : 1;
}

function positionRow(invoice: Position): OverviewRow {
  return { id: invoice.id, invoiceId: invoice.id, label: invoice.number, customer: invoice.customer,
    date: invoice.dueDate, amountPaise: String(invoice.balancePaise),
    ...(invoice.reasons.length ? { note: invoice.reasons.join(" · ") } : {}) };
}

export function groupOverview(facts: InvoiceFact[], period: Period, previousPeriod: Period,
  payments: { month: string; current: string; previous: string }[]) {
  const collected = payments.reduce((total, item) => total + BigInt(item.current), 0n);
  const previousCollected = payments.reduce((total, item) => total + BigInt(item.previous), 0n);
  const current = overviewKpis(facts, period, collected);
  const comparison = overviewKpis(facts, previousPeriod, previousCollected, true);
  const months = new Map<string, { month: string; issued: bigint; collected: bigint }>();
  const collections = new Map(payments.map(({ month, current }) => [month, BigInt(current)]));
  const month = new Date(`${period.from.slice(0, 7)}-01T00:00:00Z`);
  while (month.toISOString().slice(0, 7) <= period.to.slice(0, 7)) {
    const key = month.toISOString().slice(0, 7);
    months.set(key, { month: key, issued: 0n, collected: collections.get(key) ?? 0n });
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
  for (const invoice of facts) {
    if (withinPeriod(invoice.issuedOn, period)) months.get(invoice.issuedOn.slice(0, 7))!.issued += BigInt(invoice.totalPaise);
  }

  const overdue = new Map<string, { id: string; customer: string; amount: bigint; count: number }>();
  for (const invoice of current.positions) {
    if (invoice.dueIn >= 0) continue;
    const entry = overdue.get(invoice.customerId) ?? { id: invoice.customerId, customer: invoice.customer, amount: 0n, count: 0 };
    entry.amount += invoice.balancePaise;
    entry.count++;
    overdue.set(entry.id, entry);
  }

  return {
    period, previousPeriod,
    metrics: current.metrics,
    previousMetrics: comparison.metrics,
    aging: current.snapshot.aging,
    forecast: current.snapshot.forecast,
    attention: current.snapshot.attention,
    riskVersion: current.snapshot.riskVersion,
    trends: [...months.values()].map(({ month, issued, collected }) => ({
      month, issuedPaise: String(issued), collectedPaise: String(collected),
    })),
    risk: (["Low", "Elevated", "High"] as const).map((level) => ({
      level, count: current.risk.filter((item) => item.level === level).length,
    })),
    overdueCustomers: [...overdue.values()].sort((a, b) => balanceOrder(a.amount, b.amount) || a.id.localeCompare(b.id))
      .slice(0, 6).map(({ amount, ...item }) => ({ ...item, amountPaise: String(amount) })),
    deadlines: current.positions.filter(({ dueIn }) => dueIn >= 0 && dueIn <= 7)
      .sort((a, b) => a.dueIn - b.dueIn || balanceOrder(a.balancePaise, b.balancePaise) || a.id.localeCompare(b.id))
      .slice(0, 6).map(positionRow),
  };
}

export function invoiceDetail(facts: InvoiceFact[], period: Period, view: OverviewView, page: number) {
  let rows: OverviewRow[];
  if (view.kind === "efficiency" || view.kind === "payment-days" || view.kind === "issued") {
    rows = facts.flatMap((invoice): OverviewRow[] => {
      const days = view.kind === "payment-days" ? daysToPayment(invoice, period, false) : null;
      const date = view.kind === "efficiency" ? invoice.dueDate : view.kind === "issued" ? invoice.issuedOn : invoice.latestReceipt;
      if (invoice.issuedOn > period.to || !date || !withinPeriod(date, period) ||
        (view.kind === "efficiency" && !invoiceInDueCohort(invoice, period)) ||
        (view.kind === "issued" && !date.startsWith(view.value)) || (view.kind === "payment-days" && days === null)) return [];
      return [{
        id: invoice.id, invoiceId: invoice.id, customer: invoice.customer, label: invoice.number, date,
        amountPaise: view.kind === "efficiency" ? String(BigInt(invoice.totalPaise) - BigInt(invoice.credit ?? "0")) : invoice.totalPaise,
        ...(view.kind === "efficiency" ? { paidPaise: invoice.paid } : {}), ...(days === null ? {} : { paymentDays: days }),
      }];
    });
    rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  } else {
    const positions = closingPositions(facts, period.to);
    const ranked = view.kind === "high-risk" || view.kind === "risk" ? highestRiskByCustomer(positions) : positions;
    rows = ranked.filter((invoice) => {
      switch (view.kind) {
        case "overdue": return invoice.dueIn < 0;
        case "disputed": return invoice.disputed;
        case "due-soon": return invoice.dueIn >= 0 && invoice.dueIn <= 7;
        case "high-risk": return invoice.level === "High";
        case "risk": return invoice.level === view.value;
        case "aging": return agingBucket(-invoice.dueIn) === view.value;
        case "forecast": return invoice.balancePaise > disputeBalance(invoice) && expectedReceiptIn(invoice.dueIn) <= view.value;
        case "customer": return invoice.customerId === view.value && invoice.dueIn < 0;
        default: return true;
      }
    }).sort((a, b) => balanceOrder(a.balancePaise, b.balancePaise) || a.id.localeCompare(b.id)).map((invoice) => {
      const amountPaise = view.kind === "forecast" ? invoice.balancePaise - disputeBalance(invoice)
        : view.kind === "disputed" ? disputeBalance(invoice) : invoice.balancePaise;
      return { ...positionRow(invoice), amountPaise: String(amountPaise) };
    });
  }
  const start = (page - 1) * overviewPageSize;
  return { total: rows.length, items: rows.slice(start, start + overviewPageSize) };
}

type OverviewReport = ReturnType<typeof groupOverview>;

export function overviewCsv(report: OverviewReport) {
  const { period, previousPeriod, metrics, previousMetrics, aging, forecast, trends, risk } = report;
  return [
    ["Metric", "Unit", `${period.from} to ${period.to}`, `${previousPeriod.from} to ${previousPeriod.to}`],
    ["Outstanding", "INR paise", metrics.outstanding.amountPaise, previousMetrics.outstanding.amountPaise],
    ["Overdue", "INR paise", metrics.overdue.amountPaise, previousMetrics.overdue.amountPaise],
    ["Collected", "INR paise", metrics.collected, previousMetrics.collected],
    ["Disputed", "INR paise", metrics.disputed.amountPaise, previousMetrics.disputed.amountPaise],
    ["Due within 7 days", "INR paise", metrics.dueSoon.amountPaise, previousMetrics.dueSoon.amountPaise],
    ["High-risk customers", "customers", metrics.highRisk, previousMetrics.highRisk],
    ["Collection efficiency", "basis points", metrics.efficiencyBps, previousMetrics.efficiencyBps],
    ["Average days to payment", "hundredths of a day", metrics.paymentDaysHundredths, previousMetrics.paymentDaysHundredths],
    [], ["Aging", "INR paise", "Invoices"], ...aging.map(({ label, amountPaise, count }) => [label, amountPaise, count]),
    [], ["Forecast days", "INR paise"], ...forecast.windows.map(({ days, amountPaise }) => [days, amountPaise]),
    [], ["Month", "Issued INR paise", "Collected INR paise"], ...trends.map(({ month, issuedPaise, collectedPaise }) => [month, issuedPaise, collectedPaise]),
    [], ["Risk", "Customers"], ...risk.map(({ level, count }) => [level, count]),
  ].map((row) => row.join(",")).join("\r\n") + "\r\n";
}
