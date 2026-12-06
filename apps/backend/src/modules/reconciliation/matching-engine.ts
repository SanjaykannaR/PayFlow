import { paymentHash } from "../payments/payment-input.js";

export const matchingRule = "bank-matching-v1";

type Signals = {
  id: string; customerId: string; customer: string; label: string; amountPaise: string;
  referenceMatch: boolean; nameMatch: boolean; dateDistance: number;
};
export type InvoiceCandidate = Signals & { kind: "invoice" };
export type PaymentCandidate = Signals & { kind: "payment" };
export type Candidate = InvoiceCandidate | PaymentCandidate;
type Allocation = { invoiceId: string; amountPaise: string };
type Target = { kind: "link"; paymentId: string } | { kind: "allocate"; allocations: Allocation[] };
type Breakdown = Allocation & { label: string };
export type Suggestion = Target & { id: string; customer: string; label: string; score: number; reasons: string[]; breakdown?: Breakdown[] };

function suggestion(target: Target, customer: string, label: string, score: number, reasons: string[], breakdown?: Breakdown[]): Suggestion {
  return { ...target, id: paymentHash([matchingRule, target]), customer, label, score: Math.min(100, score), reasons, breakdown };
}

function rankSingle(credit: bigint, candidate: Candidate) {
  const available = BigInt(candidate.amountPaise);
  const exact = available === credit;
  const identified = candidate.referenceMatch || candidate.nameMatch;
  if (candidate.kind === "invoice" && (available < credit || (!exact && !identified))) return;
  if (candidate.kind === "payment" && !exact) return;

  const reasons: string[] = [];
  let score = exact ? 30 : 16;
  reasons.push(exact ? "Exact amount" : "Credit fits within the outstanding invoice balance");
  if (candidate.referenceMatch) {
    score += candidate.kind === "payment" ? 60 : 50;
    reasons.push(candidate.kind === "payment" ? "Exact transaction reference" : "Exact invoice reference");
  }
  if (candidate.nameMatch) {
    score += 23;
    reasons.push("Customer name appears in the bank description");
  }
  if (candidate.dateDistance <= 3) {
    score += 16;
    reasons.push("Dates are within three days");
  } else if (candidate.dateDistance <= 7) {
    score += 8;
    reasons.push("Dates are within seven days");
  }
  if (score < 46) return;
  const target: Target = candidate.kind === "payment"
    ? { kind: "link", paymentId: candidate.id }
    : { kind: "allocate", allocations: [{ invoiceId: candidate.id, amountPaise: String(credit) }] };
  const breakdown = target.kind === "allocate" ? [{ ...target.allocations[0], label: candidate.label }] : undefined;
  return suggestion(target, candidate.customer, candidate.label, score, reasons, breakdown);
}

function splitOptions(credit: bigint, invoices: InvoiceCandidate[]) {
  const groups = new Map<string, InvoiceCandidate[]>();
  for (const invoice of invoices) {
    if ((!invoice.referenceMatch && !invoice.nameMatch) || BigInt(invoice.amountPaise) >= credit) continue;
    const group = groups.get(invoice.customerId) ?? [];
    group.push(invoice);
    groups.set(invoice.customerId, group);
  }
  const results: Suggestion[] = [];
  for (const group of groups.values()) {
    const candidates = group.slice(0, 10);
    const visit = (index: number, remaining: bigint, picked: InvoiceCandidate[]) => {
      if (remaining === 0n && picked.length > 1) {
        const refs = picked.filter((item) => item.referenceMatch).length;
        const nearby = picked.filter((item) => item.dateDistance <= 7).length;
        const reasons = ["Same customer", "Invoice balances sum exactly to the bank credit"];
        if (refs) reasons.push(refs + " invoice references match the bank description");
        if (nearby) reasons.push(nearby + " invoice dates are within seven days");
        const allocations = picked
          .map((invoice) => ({ invoiceId: invoice.id, amountPaise: invoice.amountPaise }))
          .sort((a, b) => a.invoiceId.localeCompare(b.invoiceId));
        results.push(suggestion({ kind: "allocate", allocations }, picked[0].customer,
          picked.map((invoice) => invoice.label).join(" + "), 62 + refs * 8 + nearby * 3, reasons,
          picked.map((invoice) => ({ invoiceId: invoice.id, label: invoice.label, amountPaise: invoice.amountPaise }))));
      }
      if (remaining <= 0n || picked.length >= 4) return;
      for (let next = index; next < candidates.length; next++) {
        const invoice = candidates[next];
        const outstanding = BigInt(invoice.amountPaise);
        if (outstanding <= remaining) visit(next + 1, remaining - outstanding, [...picked, invoice]);
      }
    };
    visit(0, credit, []);
  }
  return results;
}

export function rankMatches(amountPaise: bigint, candidates: Candidate[], rejected: ReadonlySet<string> = new Set()) {
  if (amountPaise <= 0n) return [];
  const singles = candidates.map((candidate) => rankSingle(amountPaise, candidate))
    .filter((item): item is Suggestion => item !== undefined);
  return [...singles, ...splitOptions(amountPaise, candidates.filter((item) => item.kind === "invoice"))]
    .filter((item) => !rejected.has(item.id))
    .sort((a, b) => b.score - a.score || Number(b.kind === "link") - Number(a.kind === "link") || a.id.localeCompare(b.id))
    .slice(0, 6);
}
