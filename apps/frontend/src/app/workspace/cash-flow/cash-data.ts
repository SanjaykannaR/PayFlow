import { displayDate, parseRupees, rupeeInput, rupees } from "../invoices/receivables";
export { displayDate, rupeeInput, rupees };
export const path = "/workspace/cash-flow";
export const cashApi = (org: string) => "/api/v1/orgs/" + org + "/cash-flow";
export const daysOptions = [7, 30, 60, 90] as const;
export type Horizon = typeof daysOptions[number];
export const scenarioLabels = { conservative: "Conservative", expected: "Expected", optimistic: "Optimistic" };
export type Scenario = keyof typeof scenarioLabels;
export const scenarioKeys = Object.keys(scenarioLabels) as Scenario[];
export type Assumptions = Record<Scenario, { rateBps: number; delayDays: number }>;
export const categories = {
  salary: "Employee salaries", rent: "Office rent", supplier: "Supplier payments", utilities: "Utilities",
  software: "Software subscriptions", tax: "Tax obligations", loan: "Loan repayments", other: "Other expenses", income: "Other income",
};
export const frequencies = { once: "One-time", weekly: "Weekly", monthly: "Monthly", quarterly: "Quarterly", yearly: "Yearly" };
export type Category = keyof typeof categories;
export type Frequency = keyof typeof frequencies;
export type Obligation = { id: string; name: string; category: Category; amountPaise: string; dueOn: string };
export type Entry = Obligation & { version: number; endsOn: string | null; frequency: Frequency;
  history: { dueOn: string; state: "settled" | "cancelled"; settledOn: string | null; amountPaise: string; category: Category; name: string }[] };
export type Candidate = { id: string; number: string; dueOn: string; expectedOn: string | null; balancePaise: string; historyDays?: number | null };
export type Point = { date: string; inflowPaise: string; outflowPaise: string; balancePaise: string | null };
export type ScenarioReport = { scenario: Scenario; trend: Point[]; incomingPaise: string; outgoingPaise: string;
  closingPaise: string | null; minimumPaise: string | null; shortagePaise: string | null; shortageDates: string[];
  sources: { invoicesPaise: string; promisesPaise: string; manualPaise: string } };
export type Report = { version: string; asOf: string; end: string; days: Horizon; settingsVersion: number; confirmedAt: string | null;
  confirmedBalancePaise: string | null; openingPaise: string | null; assumptions: Assumptions;
  scenarios: Record<Scenario, ScenarioReport>; expenseBreakdown: { category: Category; amountPaise: string }[];
  obligations: Obligation[]; priorities: Candidate[]; candidates?: Candidate[]; disputedCount: number; disputedPaise: string; aiEnabled?: boolean;
  baselineClosingPaise?: Record<Scenario, string | null> };
export type List<T> = { items: T[]; nextCursor: string | null };
export type Snapshot = { id: string; asOf: string; days: Horizon; createdAt: string; closingPaise: string | null };
export const money = (paise: string | null) => paise === null ? "Unavailable" : rupees(paise);
export const timestamp = (date: string) => new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
}).format(new Date(date));
export const inputMoney = (paise: string | null) => paise?.startsWith("-") ? "-" + rupeeInput(paise.slice(1)) : rupeeInput(paise ?? undefined);
export function moneyInput(value: FormDataEntryValue | null, signed = false) {
  const input = String(value ?? "").trim();
  if (signed && input.startsWith("-")) {
    const positive = parseRupees(input.slice(1));
    return positive === "0" ? "0" : "-" + positive;
  }
  return parseRupees(input);
}
