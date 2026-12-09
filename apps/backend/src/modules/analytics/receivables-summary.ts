export type OpenInvoice = {
  id: string;
  number: string;
  customer: string;
  dueDate: string;
  balancePaise: bigint;
  disputed: boolean;
};

const agingLabels = ["Current", "1–30 days", "31–60 days", "61–90 days", "91+ days"] as const;
const horizons = [7, 30, 60] as const;
const dayMilliseconds = 86_400_000;

export function summarizeReceivables(invoices: OpenInvoice[], asOf: string) {
  const dueBuckets = agingLabels.map((label) => ({ label, balance: 0n, count: 0 }));
  const forecast = horizons.map((days) => ({ days, inflow: 0n }));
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
    const dueIn = (Date.parse(invoice.dueDate) - Date.parse(asOf)) / dayMilliseconds;
    const daysOverdue = Math.max(0, -dueIn);
    const bucket = dueBuckets[daysOverdue === 0 ? 0 : daysOverdue <= 30 ? 1 : daysOverdue <= 60 ? 2 : daysOverdue <= 90 ? 3 : 4];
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
    if (invoice.disputed) {
      disputed += balancePaise;
      disputedCount++;
    } else {
      const expectedIn = dueIn < 0 ? 7 : dueIn;
      for (const window of forecast) {
        if (expectedIn <= window.days) window.inflow += balancePaise;
      }
    }

    if (daysOverdue || invoice.disputed) {
      const overdueScore = daysOverdue === 0 ? 0 : daysOverdue <= 30 ? 25 : daysOverdue <= 60 ? 45 : 60;
      const score = Math.min(100, overdueScore + (invoice.disputed ? 40 : 0));
      const reasons = [];
      if (daysOverdue) reasons.push(`${daysOverdue} days overdue (+${overdueScore})`);
      if (invoice.disputed) reasons.push("Active dispute (+40)");
      attention.push({ ...invoice, daysOverdue, score, level: score >= 60 ? "High" : score >= 25 ? "Elevated" : "Low", reasons });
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
      version: "receivables-forecast-v1",
      disputedPaise: String(disputed),
      windows: forecast.map(({ days, inflow }) => ({ days, amountPaise: String(inflow) })),
    },
    attention: attention.slice(0, 5).map((invoice) => ({ ...invoice, balancePaise: String(invoice.balancePaise) })),
  };
}
