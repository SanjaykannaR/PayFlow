export type Customer = {
  organizationId: string;
  id: string; name: string; companyName: string | null; contactPerson: string | null; email: string | null;
  phone: string | null; gstin: string | null; billingAddress: string | null; paymentTermsDays: number | null;
  creditLimitPaise: string | null; collectionPreference: "email" | "paused"; status: "active" | "archived";
  category: "standard" | "priority" | "strategic";
};

export type DirectoryCustomer = Customer & {
  outstandingPaise: string; overduePaise: string; risk: "low" | "elevated" | "high" | "unrated";
  lastPaymentDate: string | null;
};

export type Contact = { id: string; name: string; email: string | null; phone: string | null; role: string | null };
export type FinanceSummary = {
  invoicedPaise: string; collectedPaise: string; outstandingPaise: string; overduePaise: string;
  lastPaymentDate: string | null; settledInvoices: number; averageDelayHundredths: number | null;
  onTimeBps: number | null; utilizationBps: string | null; brokenPromises: number;
};

export const customerPath = "/workspace/customers";
export const tabs = [
  ["overview", "Overview"], ["invoices", "Invoices"], ["payments", "Payments"], ["payment-behavior", "Payment Behavior"],
  ["risk-analysis", "Risk Analysis"], ["communications", "Communications"], ["payment-promises", "Payment Promises"],
  ["disputes", "Disputes"], ["documents", "Documents"], ["activity-timeline", "Activity Timeline"],
] as const;
export type CustomerTab = typeof tabs[number][0];
export const riskLabel = { low: "Low", elevated: "Elevated", high: "High", unrated: "Unrated" };
export const riskTone = { low: "green", elevated: "amber", high: "rose", unrated: "slate" };
export type DirectoryQuery = Record<string, string | string[] | undefined>;

export function directoryQuery(search: DirectoryQuery) {
  const params = new URLSearchParams();
  for (const key of ["q", "status", "risk", "sort", "direction", "page"]) {
    const value = search[key];
    if (typeof value === "string" && value.trim()) params.set(key, value.trim());
  }
  return params;
}

export function profileHref(id: string, tab: CustomerTab = "overview", page = 1) {
  return `${customerPath}/${id}?tab=${tab}${page > 1 ? `&page=${page}` : ""}`;
}

export function basisPercentage(value: string | number | null) {
  if (value === null) return "Unavailable";
  const count = BigInt(value);
  return `${(count / BigInt(100)).toLocaleString("en-IN")}.${(count % BigInt(100)).toString().padStart(2, "0")}%`;
}
