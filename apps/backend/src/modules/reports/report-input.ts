import { BadRequestException } from "@nestjs/common";
import { overviewRange } from "../analytics/overview-input.js";
import { identifier, object } from "../receivables/input.js";

export const reports = {
  aging: "Accounts Receivable Aging", outstanding: "Outstanding Invoices", overdue: "Overdue Invoices",
  statement: "Customer Statement", payments: "Payment Collection", performance: "Collection Performance",
  behavior: "Customer Payment Behavior", risk: "Risk Intelligence", forecast: "Cash Flow Forecast",
  disputes: "Dispute Management", activity: "AI Collection Activity", workflows: "Workflow Performance",
} as const;
export type Kind = keyof typeof reports;
export function kind(value: string): Kind {
  if (!Object.hasOwn(reports, value)) throw new BadRequestException("Unknown report");
  return value as Kind;
}
export const restricted = (type: Kind) => type === "activity" || type === "workflows";
function choice(value: unknown, choices: string[]) {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !choices.includes(value)) throw new BadRequestException("Invalid report filter");
  return value;
}
export function filters(raw: unknown) {
  const q = object(raw, ["from","to","customer","status","risk","page","format"]);
  if (q.page !== undefined && (typeof q.page !== "string" || !/^[1-9]\d{0,5}$/.test(q.page))) throw new BadRequestException("Invalid page");
  return { ...overviewRange({from: q.from, to: q.to}), page: Number(q.page ?? 1),
    customer: q.customer ? identifier(q.customer,"customer") : undefined,
    status: choice(q.status, ["open","partial","settled","cancelled","written_off"]),
    risk: choice(q.risk, ["low","medium","high","insufficient","unassessed"]),
    format: choice(q.format, ["csv","pdf"]) };
}
export type Filters = ReturnType<typeof filters>;
export const definitions = {
  invoiced: ["Total invoiced","paise","Gross issued invoice totals by UTC issue date, including subsequently cancelled invoices, as in Overview."],
  collected: ["Total collected","paise","Signed cash events by receipt or reversal date, including unapplied cash. With an invoice status filter, only matched allocation amounts are counted, by effective allocation or reversal date."],
  outstanding: ["Outstanding balance","paise","Issued face value less effective allocations, credits and write-offs at period end. Excludes invoices cancelled by closing."],
  overdue: ["Overdue percentage","%","100 × overdue closing balance / outstanding balance. An invoice becomes overdue the day after its due date."],
  ontime: ["On-time payment","%","100 × invoices fully settled in cash by due date / invoices fully settled in cash during the period. Uses latest effective allocation."],
  delay: ["Average payment delay","days","Mean of max(0, settlement date − due date) for the same fully cash-settled invoices. Partial and credit settlements are excluded."],
  dso: ["Days sales outstanding","days","Closing receivables × inclusive period days / gross issued invoice sales. A balance-based estimate using invoice sales as credit sales. Shown for at least 30 days and positive sales."],
  efficiency: ["Collection performance","%","100 × cumulative effective allocations / invoice face value net of credits for invoices due during the period, excluding cancelled invoices."],
  disputed: ["Disputed amount","paise","Active claim at closing capped at remaining invoice balance. Legacy claims without amounts cover the remaining balance."],
  recovery: ["Overdue cash recovered","paise","Effective allocations after invoice due date, less reversals of those allocations in the period. Monthly totals form the recovery trend."],
} as const;

