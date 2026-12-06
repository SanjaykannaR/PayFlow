export const riskPath = "/workspace/risk-intelligence";
export const labels = { high: "High", medium: "Medium", low: "Low", insufficient: "Insufficient history", pending: "Pending assessment" };
export const factorLabels = {
  late: "Historical late-payment rate", overdue: "Current overdue period", unpaid: "Unpaid invoice value ratio",
  promises: "Broken payment promise rate", disputes: "Unresolved disputes",
};
export type Category = keyof typeof labels;
export type Thresholds = { mediumFrom: number; highFrom: number; revision: number };
export type Factor = { id: keyof typeof factorLabels; weight: number; normalizedBps: number | null;
  contributionHundredths: number | null; reason: string };
export type Result = { score: number | null; category: Category; minimum: number; maximum: number; factors: Factor[] };
export type Snapshot = { id: string; score: number | null; category: Category; version: string; thresholdRevision: number;
  mediumFrom: number; highFrom: number; calculatedAt: string };
export type Assessment = Snapshot & { outstandingPaise: string; result: Result;
  behavior: { settled: number; late: number; eligiblePromises: number; missedPromises: number };
  invoiceResults: (Result & { id: string; dueDate: string; outstandingPaise: string; daysOverdue: number })[] };
export type Summary = { id: string; name: string; score: number | null; category: Category; outstandingPaise: string; calculatedAt: string | null };
export type Dashboard = { assessedCustomers: number; thresholds: Thresholds;
  distribution: { category: Category; count: number; outstandingPaise: string }[];
  trends: { date: string; low: number; medium: number; high: number; insufficient: number }[];
  invoices: { id: string; number: string; customerId: string; customer: string; score: number;
    category: Category; outstandingPaise: string; daysOverdue: number }[];
  changes: { id: string; customerId: string; customer: string; score: number | null; fromScore: number | null;
    category: Category; fromCategory: Category; calculatedAt: string }[] };
export type Advice = { factor: Factor["id"]; action: string; explanation: string };
export type Detail = { customer: { id: string; name: string; archivedAt: string | null }; pending: boolean; assessment: Assessment | null;
  timeline: { items: Snapshot[]; nextCursor: string | null }; recommendedActions: Advice[];
  agent: { enabled: boolean; report: { generatedAt: string; suggestions: Advice[] } | null };
  records: {
    invoices: { id: string; number: string; dueDate: string; balancePaise: string }[];
    promises: { id: string; status: string; dueDate: string; amountPaise: string; resolvedOn: string | null }[];
    disputes: { id: string; invoiceId: string; number: string; status: string; reason: string;
      history: { status: string; note: string | null; date: string }[] }[];
    payments: { id: string; number: string; dueDate: string; settledOn: string; totalPaise: string }[];
  } };

export function riskTime(value: string) {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(value)) + " UTC";
}
