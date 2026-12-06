export type Status = "unmatched" | "matched" | "duplicate" | "excluded";
export type BankRow = { id: string; source: string; postedOn: string; amountPaise: string;
  reference: string | null; description: string; status: Status; duplicateOf: string | null; paymentId: string | null };
export type Dashboard = Record<"imported" | "matched" | "unmatched" | "suggested" | "duplicates" | "excluded", number> & {
  unreconciledPaise: string;
};
export type Suggestion = { id: string; customer: string; label: string; score: number; reasons: string[]; kind: "link" | "allocate";
  paymentId?: string; breakdown?: { invoiceId: string; label: string; amountPaise: string }[] };
export type History = { sequence: number; kind: string; actorId: string; actor: string | null; createdAt: string;
  note: string | null; paymentId: string | null };
export type Detail = BankRow & { createdPayment: boolean; rowNumber: number; ruleVersion: string; suggestions: Suggestion[];
  history: History[]; nextBefore: number | null; import: { actorId: string; actor: string | null; createdAt: string } };
export type Target = { id: string; customerId: string; customer: string; label: string; amountPaise: string; date: string };
export const statuses: Record<Status, string> = { unmatched: "Unmatched", matched: "Matched", duplicate: "Duplicate", excluded: "Excluded" };

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(Array.isArray(data?.message) ? data.message.join(" ") : data?.message ?? "Reconciliation data is temporarily unavailable.");
  }
  return data;
}
