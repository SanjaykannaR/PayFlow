export type OpenInvoice = {
  id: string;
  number: string;
  customer: string;
  dueDate: string;
  balancePaise: bigint;
  disputed: boolean;
  disputedPaise?: bigint | null;
};

const agingLabels = ["Current", "1–30 days", "31–60 days", "61–90 days", "91+ days"] as const;
const horizons = [7, 30, 60] as const;
const dayMilliseconds = 86_400_000;
export const invoiceRiskRules = { first: 25, second: 45, severe: 60, dispute: 40, high: 60, elevated: 25 } as const;

export function daysBetween(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / dayMilliseconds;
}

export function assessInvoiceRisk(daysOverdue: number, disputed: boolean) {
  const rule = invoiceRiskRules;
  const overdueScore = daysOverdue <= 0 ? 0 : daysOverdue <= 30 ? rule.first : daysOverdue <= 60 ? rule.second : rule.severe;
  const score = Math.min(100, overdueScore + (disputed ? rule.dispute : 0));
  const reasons: string[] = [];
  if (daysOverdue > 0) reasons.push(`${daysOverdue} days overdue (+${overdueScore})`);
  if (disputed) reasons.push(`Active dispute (+${rule.dispute})`);
  const level = score >= rule.high ? "High" : score >= rule.elevated ? "Elevated" : "Low";
  return { score, level, reasons };
}

export function agingBucket(daysOverdue: number) {
  return daysOverdue <= 0 ? 0 : daysOverdue <= 30 ? 1 : daysOverdue <= 60 ? 2 : daysOverdue <= 90 ? 3 : 4;
}

export function expectedReceiptIn(dueIn: number) {
  return dueIn < 0 ? 7 : dueIn;
}

export function disputeBalance(invoice: Pick<OpenInvoice, "balancePaise" | "disputed" | "disputedPaise">) {
  if (!invoice.disputed) return 0n;
  return invoice.disputedPaise == null || invoice.disputedPaise > invoice.balancePaise ? invoice.balancePaise : invoice.disputedPaise;
}

export function summarizeReceivables(invoices: OpenInvoice[], asOf: string, windows: readonly number[] = horizons) {
  const dueBuckets = agingLabels.map((label) => ({ label, balance: 0n, count: 0 }));
  const forecast = windows.map((days) => ({ days, inflow: 0n }));
  let outstanding = 0n;
  let overdue = 0n;
  let disputed = 0n;
  let dueSoon = 0n;
  let overdueCount = 0;
  let disputedCount = 0;
  let dueSoonCount = 0;
  const attention = [];

  for (const invoice of invoices) {
    const { balancePaise } = invoice;
    const dueIn = daysBetween(asOf, invoice.dueDate);
    const daysOverdue = Math.max(0, -dueIn);
    const bucket = dueBuckets[agingBucket(daysOverdue)];
    bucket.balance += balancePaise;
    bucket.count++;
    outstanding += balancePaise;
    if (dueIn < 0) {
      overdue += balancePaise;
      overdueCount++;
    }
    if (dueIn >= 0 && dueIn <= 7) {
      dueSoon += balancePaise;
      dueSoonCount++;
    }
    const contested = disputeBalance(invoice);
    if (invoice.disputed) {
      disputed += contested;
      disputedCount++;
    }
    const expectedIn = expectedReceiptIn(dueIn);
    for (const window of forecast) {
      if (expectedIn <= window.days) window.inflow += balancePaise - contested;
    }

    if (daysOverdue || invoice.disputed) {
      attention.push({ ...invoice, daysOverdue, ...assessInvoiceRisk(daysOverdue, invoice.disputed) });
    }
  }

  attention.sort((left, right) => right.score - left.score ||
    (left.balancePaise === right.balancePaise ? left.id.localeCompare(right.id) : left.balancePaise > right.balancePaise ? -1 : 1));
  return {
    asOf,
    totals: {
      outstanding: { amountPaise: String(outstanding), count: invoices.length },
      overdue: { amountPaise: String(overdue), count: overdueCount },
      disputed: { amountPaise: String(disputed), count: disputedCount },
      dueSoon: { amountPaise: String(dueSoon), count: dueSoonCount },
    },
    aging: dueBuckets.map(({ label, count, balance }) => ({
      label, count, amountPaise: String(balance), percent: outstanding ? Number(balance * 100n / outstanding) : 0,
    })),
    riskVersion: "invoice-risk-v1",
    forecast: {
      version: windows.includes(90) ? "receivables-forecast-v2" : "receivables-forecast-v1",
      disputedPaise: String(disputed),
      windows: forecast.map(({ days, inflow }) => ({ days, amountPaise: String(inflow) })),
    },
    attention: attention.slice(0, 5).map(({ disputedPaise: _claim, ...invoice }) =>
      ({ ...invoice, balancePaise: String(invoice.balancePaise), disputedPaise: String(disputeBalance({ ...invoice, disputedPaise: _claim })) })),
  };
}
