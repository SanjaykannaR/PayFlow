import type { RiskFactor, RiskResult, RiskInvoiceResult } from "@payflow/db/schema";
import { daysBetween } from "../analytics/receivables-summary.js";

export const riskVersion = "collection-risk-v1";
export const defaultThresholds = { mediumFrom: 35, highFrom: 70, revision: 0 };
export type Thresholds = typeof defaultThresholds;
const overdueCap = 90;
const weights = { late: 30, overdue: 25, unpaid: 20, promises: 15, disputes: 10 } as const;

export type InvoiceEvidence = {
  id: string; number: string; dueDate: string; totalPaise: string; balancePaise: string;
  settledOn: string | null; disputed: boolean;
};
export type Behavior = { settled: number; late: number; eligiblePromises: number; missedPromises: number };

function ratio(numerator: bigint, denominator: bigint) {
  if (denominator <= 0n || numerator <= 0n) return 0;
  return numerator >= denominator ? 10_000 : Number((numerator * 10_000n + denominator / 2n) / denominator);
}

function factor(id: RiskFactor["id"], normalizedBps: number | null, reason: string): RiskFactor {
  const weight = weights[id];
  return { id, weight, normalizedBps,
    contributionHundredths: normalizedBps === null ? null : Math.floor((weight * normalizedBps + 50) / 100), reason };
}

function assess(factors: RiskFactor[], thresholds: Thresholds): RiskResult {
  const raw = factors.reduce((sum, current) => sum + current.weight * (current.normalizedBps ?? 0), 0);
  const minimum = Math.floor((raw + 5_000) / 10_000);
  const unavailableWeight = factors.reduce((sum, current) => sum + (current.normalizedBps === null ? current.weight : 0), 0);
  const score = unavailableWeight ? null : minimum;
  const category = score === null ? "insufficient" : score >= thresholds.highFrom ? "high" : score >= thresholds.mediumFrom ? "medium" : "low";
  return { score, category, minimum, maximum: Math.min(100, minimum + unavailableWeight), factors };
}

export function calculateRisk(invoices: InvoiceEvidence[], promises: Pick<Behavior, "eligiblePromises" | "missedPromises">,
  date: string, thresholds: Thresholds) {
  const settled = invoices.filter(({ settledOn }) => settledOn !== null);
  const late = settled.filter((invoice) => invoice.settledOn! > invoice.dueDate).length;
  const behavior: Behavior = { settled: settled.length, late, ...promises };
  const history = factor("late", settled.length ? ratio(BigInt(late), BigInt(settled.length)) : null,
    settled.length ? late + " of " + settled.length + " cash-settled invoices were paid late." : "No fully cash-settled invoices are available.");
  const promise = factor("promises", ratio(BigInt(promises.missedPromises), BigInt(promises.eligiblePromises)),
    promises.eligiblePromises ? promises.missedPromises + " of " + promises.eligiblePromises + " eligible promises were missed or kept late."
      : "There are no eligible payment promises.");

  function forPosition(days: number, balance: bigint, total: bigint, disputed: boolean) {
    return assess([
      history,
      factor("overdue", ratio(BigInt(days), BigInt(overdueCap)),
        days ? days + " days overdue. The factor reaches its cap at 90 days." : "There is no overdue balance."),
      factor("unpaid", ratio(balance, total), total ? "Outstanding balance divided by original issued value." : "There is no issued invoice value."),
      promise,
      factor("disputes", disputed ? 10_000 : 0, disputed ? "An invoice dispute is open or in review." : "There is no unresolved invoice dispute."),
    ], thresholds);
  }

  let days = 0;
  let outstandingPaise = 0n;
  let issued = 0n;
  const invoiceResults: RiskInvoiceResult[] = [];
  for (const invoice of invoices) {
    const total = BigInt(invoice.totalPaise);
    const balance = BigInt(invoice.balancePaise);
    issued += total;
    if (balance <= 0n) continue;
    outstandingPaise += balance;
    const daysOverdue = Math.max(0, daysBetween(invoice.dueDate, date));
    days = Math.max(days, daysOverdue);
    invoiceResults.push({ id: invoice.id, number: invoice.number, dueDate: invoice.dueDate,
      outstandingPaise: String(balance), daysOverdue, ...forPosition(daysOverdue, balance, total, invoice.disputed) });
  }
  invoiceResults.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.daysOverdue - a.daysOverdue || a.id.localeCompare(b.id));
  const result = forPosition(days, outstandingPaise, issued, invoices.some((invoice) => invoice.disputed));
  return { result, invoiceResults, behavior, outstandingPaise };
}
