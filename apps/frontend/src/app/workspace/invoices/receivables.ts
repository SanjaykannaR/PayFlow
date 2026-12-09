export type Page<T> = { items: T[]; nextCursor: string | null };
export type InvoiceLine = { description: string; quantity: number; unitPricePaise: string; totalPaise: string;
  kind: "product" | "service"; taxCode: string | null; gstRateBps: number; taxPaise: string; discountPaise: string };
export type InvoiceDocument = { id: string; name: string; size: number; mediaType: string; createdAt: string };
export type InvoiceCredit = { id: string; number: string; amountPaise: string; taxPaise: string; reason: string; createdAt: string };
export type InvoiceEvent = { id: string; action: string; createdAt: string; actor: string | null };
export type Recurrence = { active: boolean; nextRunOn: string; frequencyMonths: number; lastDraftId: string | null };
export type Invoice = { id: string; customerId: string; number: string; status: "draft" | "issued" | "cancelled" | "written_off";
  dueDate: string; issuedAt: string | null; closedAt: string | null; closureReason: string | null; totalPaise: string;
  balancePaise: string; taxPaise: string; discountPaise: string; gstMode: "none" | "intra" | "union" | "inter";
  taxComponents: { cgst: string; local: string; igst: string }; paidPaise: string; creditPaise: string; writeOffPaise: string;
  paymentStatus: "not_applicable" | "unpaid" | "partially_paid" | "paid"; overdue: boolean; daysOverdue: number;
  disputeStatus: Exclude<DisputeStatus, "resolved" | "closed" | "rejected"> | null; hasActiveDispute: boolean; risk: { score: number; level: string; reasons: string[] } | null;
  notes: string | null; paymentTermsDays: number | null; sellerAddress: string | null; sellerGstin: string | null;
  placeOfSupply: string | null; items: InvoiceLine[]; documents: InvoiceDocument[]; credits: InvoiceCredit[] };
export type InvoiceSummary = Omit<Invoice, "items" | "documents" | "credits"> & { customerName: string };
export type Payment = { id: string; receivedOn: string; amountPaise: string; allocatedPaise?: string; status?: string };
export type DisputeStatus = "open" | "in_review" | "awaiting_customer" | "negotiation" | "escalated" | "resolved" | "closed" | "rejected";
export type Dispute = { id: string; reason: string; status: DisputeStatus; history: {
  sequence: number; toStatus: DisputeStatus; createdAt: string; note: string | null;
}[] };

const paisePerRupee = BigInt(100);

export function rupees(paise: string) {
  const raw = BigInt(paise);
  const value = raw < BigInt(0) ? -raw : raw;
  return `${raw < BigInt(0) ? "−" : ""}₹${(value / paisePerRupee).toLocaleString("en-IN")}.${String(value % paisePerRupee).padStart(2, "0")}`;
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

export const statusLabel = { open: "Open", in_review: "Under Review", awaiting_customer: "Awaiting Customer", negotiation: "Negotiation",
  escalated: "Escalated", resolved: "Resolved", closed: "Closed", rejected: "Rejected" };

const dateLabel = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function displayDate(date: string) {
  return dateLabel.format(new Date(`${date}T00:00:00Z`));
}
