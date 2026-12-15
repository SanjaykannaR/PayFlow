export const reportTitles = {
  aging: "Accounts Receivable Aging", outstanding: "Outstanding Invoices", overdue: "Overdue Invoices",
  statement: "Customer Statement", payments: "Payment Collection", performance: "Collection Performance",
  behavior: "Customer Payment Behavior", risk: "Risk Intelligence", forecast: "Cash Flow Forecast",
  disputes: "Dispute Management", activity: "AI Collection Activity", workflows: "Workflow Performance",
};
export type Report = {
  title: string; type: keyof typeof reportTitles; organization: string; generatedAt: string;
  period: { from: string; to: string }; previousPeriod: { from: string; to: string };
  metrics: Record<string, string | null>; previous: Record<string, string | null>;
  definitions: Record<string, [string, string, string]>;
  chart: { label: string; value: string }[]; previousChart: { label: string; value: string }[];
  recoveryTrend: { label: string; value: string }[];
  items: { date: string; label: string; customer: string; detail: string; value: string | null; href: string }[];
  unit: string; chartUnit: string; total: number; page: number; previousTotal: number;
  notes: string[];
};
export type Saved = { id: string; name: string; kind: string; filters: Record<string,string>; nextAt: string | null;
  generatedAt: string | null; summary: Report | { error: string } | null };
export function display(value: string | null | undefined, unit: string) {
  if (value == null) return "Unavailable";
  if (unit !== "paise") return value + " " + unit;
  const n = BigInt(value), abs = n < BigInt(0) ? -n : n;
  return (n < BigInt(0) ? "−" : "") + "₹" + (abs / BigInt(100)).toLocaleString("en-IN") + "." + String(abs % BigInt(100)).padStart(2,"0");
}

