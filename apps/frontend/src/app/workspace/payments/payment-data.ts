export const paymentPath = "/workspace/payments";
export const paymentMethods = { bank_transfer: "Bank transfer", upi: "UPI", cash: "Cash", cheque: "Cheque",
  gateway: "Payment gateway", other: "Other" } as const;
export const paymentStatuses = { allocated: "Allocated", partially_allocated: "Partially allocated",
  unallocated: "Unallocated", reversed: "Reversed" } as const;

export type PaymentRow = {
  id: string; customerId: string; customer: string; receivedOn: string; amountPaise: string;
  method: keyof typeof paymentMethods; transactionReference: string | null; recordedBy: string | null; recordedById: string | null;
  invoiceReferences: string[]; appliedPaise: string; unallocatedPaise: string; status: keyof typeof paymentStatuses;
};
export type PaymentDetail = PaymentRow & {
  allocations: { invoiceId: string; invoiceNumber: string; amountPaise: string; appliedOn: string }[];
  evidence: { id: string; name: string; size: number; mediaType: string }[];
  reversal: { reason: string; actorId: string; actor: string | null; createdAt: string } | null;
};
export type PaymentDashboard = { totalPaise: string; thisMonthPaise: string; unallocatedPaise: string; partialInvoices: number;
  methods: { method: keyof typeof paymentMethods; amountPaise: string; count: number }[];
  months: { month: string; amountPaise: string }[] };
export type Search = Record<string, string | string[] | undefined>;

export function paymentFilters(search: Search) {
  const query = new URLSearchParams({ sort: "newest" });
  for (const field of ["q", "method", "status", "sort", "from", "to", "customerId", "invoiceId", "after"]) {
    const value = search[field];
    if (typeof value === "string" && value.trim()) query.set(field, value.trim());
  }
  return query;
}
