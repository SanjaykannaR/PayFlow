export type Page<T> = { items: T[]; nextCursor: string | null };
export type InvoiceLine = { description: string; quantity: number; unitPricePaise: string; totalPaise: string };
export type Invoice = { id: string; customerId: string; number: string; status: "draft" | "issued";
  dueDate: string; totalPaise: string; balancePaise: string; items: InvoiceLine[] };
export type InvoiceSummary = Omit<Invoice, "items"> & { customerName: string; hasActiveDispute: boolean };
export type Payment = { id: string; receivedOn: string; amountPaise: string };
export type DisputeStatus = "open" | "in_review" | "resolved" | "rejected";
export type Dispute = { id: string; reason: string; status: DisputeStatus; history: {
  sequence: number; toStatus: DisputeStatus; createdAt: string; note: string | null;
}[] };

const paisePerRupee = BigInt(100);

export function rupees(paise: string) {
  const value = BigInt(paise);
  return `₹${(value / paisePerRupee).toLocaleString("en-IN")}.${String(value % paisePerRupee).padStart(2, "0")}`;
}

export function parseRupees(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !/^[0-9]{1,13}(?:\.[0-9]{1,2})?$/.test(value)) {
    throw new Error("Enter a rupee amount with up to two decimal places.");
  }
  const [whole, fraction = ""] = value.split(".");
  return String(BigInt(whole) * paisePerRupee + BigInt(fraction.padEnd(2, "0")));
}

export function rupeeInput(paise?: string) {
  if (!paise) return "";
  return rupees(paise).slice(1).replaceAll(",", "");
}

export const statusLabel = { open: "Open", in_review: "In review", resolved: "Resolved", rejected: "Rejected" };

const dateLabel = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function displayDate(date: string) {
  return dateLabel.format(new Date(`${date}T00:00:00Z`));
}

export function invoiceStatus(invoice: Omit<Invoice, "items">, today: string, disputed = false) {
  if (invoice.status === "draft") return { label: "Draft", tone: "slate" };
  if (invoice.balancePaise === "0") return { label: "Paid", tone: "green" };
  if (disputed) return { label: "Disputed", tone: "rose" };
  if (invoice.dueDate < today) return { label: "Overdue", tone: "amber" };
  if (invoice.balancePaise !== invoice.totalPaise) return { label: "Partially paid", tone: "indigo" };
  return { label: "Open", tone: "indigo" };
}
