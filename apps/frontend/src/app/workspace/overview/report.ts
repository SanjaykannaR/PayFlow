export type Period = { from: string; to: string };
type Metric = { amountPaise: string; count: number };
export type Kpis = {
  outstanding: Metric; overdue: Metric; disputed: Metric; dueSoon: Metric; collected: string;
  highRisk: number; efficiencyBps: number | null; paymentDaysHundredths: number | null;
};
export type ReportRow = {
  id: string; invoiceId: string | null; label: string; customer: string | null;
  date: string; amountPaise: string; note?: string; paidPaise?: string; paymentDays?: number; type?: "invoice" | "payment";
};
export type OverviewReport = {
  period: Period; previousPeriod: Period; metrics: Kpis; previousMetrics: Kpis;
  aging: { label: string; count: number; amountPaise: string; percent: number }[];
  forecast: { version: string; disputedPaise: string; windows: { days: number; amountPaise: string }[] };
  attention: { id: string; number: string; customer: string; dueDate: string; score: number; level: string; reasons: string[]; balancePaise: string }[];
  riskVersion: string;
  trends: { month: string; issuedPaise: string; collectedPaise: string }[];
  risk: { level: string; count: number }[];
  overdueCustomers: { id: string; customer: string; count: number; amountPaise: string }[];
  deadlines: ReportRow[];
  transactions: ReportRow[];
  operations: {
    runs: { id: string; invoiceId: string; number: string; date: string; status: "running" | "failed" | "drafted" }[];
    pendingApprovals: number;
    approvals: { id: string; invoiceId: string; number: string; date: string }[];
  } | null;
  insights: {
    enabled: boolean; hasSignals: boolean;
    report: { generatedAt: string; suggestions: { topic: string; summary: string }[] } | null;
  } | null;
};

export const detailsPath = "/workspace/overview/details";
export const monthFormat = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
export const numberFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

export function reportQuery(period: Period) {
  return new URLSearchParams(period);
}

export function detailHref(period: Period, view: string, page = 1) {
  const query = reportQuery(period);
  query.set("view", view);
  if (page > 1) query.set("page", String(page));
  return `${detailsPath}?${query}`;
}

export type Search = Record<string, string | string[] | undefined>;

export function queryFields(search: Search, keys: string[]) {
  return new URLSearchParams(keys.flatMap((key) => {
    const value = search[key];
    if (Array.isArray(value)) return value.map((entry) => [key, entry]);
    return value === undefined || value === "" ? [] : [[key, value]];
  }));
}
