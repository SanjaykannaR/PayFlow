export const approvalPath = "/workspace/approvals";

export const types = {
  reminder: "AI payment reminder",
  formal_communication: "Formal collection communication",
  reconciliation: "Reconciliation proposal",
  payment_reversal: "Payment reversal",
  dispute_escalation: "Dispute escalation",
  workflow: "Sensitive workflow action",
};

export const statuses = {
  pending: "Pending", changes_requested: "Changes requested", approved: "Approved · queued",
  rejected: "Rejected", cancelled: "Cancelled", expired: "Expired",
  executing: "Executing", executed: "Executed", failed: "Failed",
};

export type ApprovalType = keyof typeof types;
export type ApprovalStatus = keyof typeof statuses;
export type ApprovalRow = {
  id: string; type: ApprovalType; status: ApprovalStatus; priority: boolean; createdAt: string;
  amountPaise: string | null; customer: string | null; invoice: string | null; assignee: string | null;
};
type Context = { id: string; number?: string; name?: string; balancePaise?: string; allocatedPaise?: string; status?: string; amountPaise?: string };
export type Payload = { reason?: string; recipient?: string; subject?: string; body?: string; revision?: number; operation?: "confirm" | "unmatch" };
export type ApprovalDetail = ApprovalRow & {
  version: number; resourceId: string; invoiceId: string | null; customerId: string | null; agentRunId: string | null;
  createdBy: string; assignedTo: string | null; requester: string | null; approver: string | null; approvedBy: string | null;
  updatedAt: string; expiresAt: string; viewer: string; sensitive: boolean; deliveryStatus: string | null; outcome: string | null;
  payload: Payload;
  evidence: {
    customer?: Context; invoice?: Context; invoices?: Context[]; payment?: Context & { invoices: Context[] };
    bank?: { reference: string | null; date: string }; dispute?: { reason: string; status: string };
    suggestion?: { label: string; score: number; reasons: string[] };
    risk?: { score: number | null; category: string; version: string; calculatedAt: string };
    recommendedOn?: string;
  };
  history: { id: string; actor: string | null; actorId: string; version: number; action: string; note: string | null; createdAt: string }[];
  versions: { version: number; actorId: string; createdAt: string; payload: Payload }[];
};

export function approvalTime(iso: string) {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(iso));
}

export const readable = (value: string) => value.replaceAll("_", " ");
