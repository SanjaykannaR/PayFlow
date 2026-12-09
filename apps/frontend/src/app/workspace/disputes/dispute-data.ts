import { displayDate, parseRupees, rupeeInput, rupees } from "../invoices/receivables";
export { displayDate, parseRupees, rupeeInput, rupees };
export const path = "/workspace/disputes";
export const apiPath = (org: string) => "/api/v1/orgs/" + org + "/disputes";
export const statuses = { open: "Open", in_review: "Under Review", awaiting_customer: "Awaiting Customer", negotiation: "Negotiation",
  escalated: "Escalated", resolved: "Resolved", closed: "Closed", rejected: "Closed · Rejected" };
export const categories = { invoice_amount: "Incorrect invoice amount", quality: "Product or service quality", delivery: "Delivery disagreement",
  contract: "Contract disagreement", already_paid: "Payment already made", documentation: "Missing documentation",
  refusal: "Customer refusal to pay", other: "Other" };
export const priorities = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
export const evidenceKinds = { invoice: "Invoice document", purchase_order: "Purchase order", contract: "Contract",
  delivery: "Delivery confirmation", email: "Email record", payment: "Payment evidence", other: "Supporting attachment" };
export const outcomes = { agreement: "Negotiated settlement", corrected: "Invoice correction agreed", payment_verified: "Payment verified",
  withdrawn: "Claim withdrawn", other: "Other resolution" };
export const strategies = { request_evidence: "Request supporting evidence", clarify_position: "Clarify the issue", discuss_settlement: "Discuss settlement" };
export const channels = { email: "Email", phone: "Phone call", meeting: "Meeting", other: "Other channel" };
export const statusActive = (status: keyof typeof statuses) => !["resolved", "closed", "rejected"].includes(status);
export const caseRef = (number: number) => "DSP-" + number;
export const stamp = (date: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short",
  timeZone: "Asia/Kolkata" }).format(new Date(date));
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export type List<T> = { items: T[]; nextCursor: string | null };
export type CaseRow = { id: string; caseNumber: number; status: keyof typeof statuses; category: keyof typeof categories;
  priority: keyof typeof priorities; reason: string; updatedAt: string; assignedName: string | null;
  invoiceId: string; invoiceNumber: string; customerId: string; customer: string; claimedPaise: string; exposurePaise: string };
export type Activity = { id: string; kind: "note" | "inbound" | "outbound" | "draft"; channel: keyof typeof channels | null;
  body: string; subject: string | null; recipient: string | null; strategy: keyof typeof strategies | null;
  actor: string | null; approvedAt: string | null; approvedBy: string | null; approvalCurrent: boolean; createdAt: string };
export type CaseDetail = Omit<CaseRow, "claimedPaise" | "exposurePaise" | "invoiceNumber" | "customerId" | "assignedName" | "customer"> & {
  version: number; assignee: string | null; createdAt: string; amountPaise: string | null; invoice: Pick<CaseRow,
    "invoiceId" | "invoiceNumber" | "customerId" | "customer" | "assignedName" | "exposurePaise"> & {
    dueOn: string; balancePaise: string; recipient: string | null;
  };
  history: { sequence: number; fromStatus: keyof typeof statuses | null; toStatus: keyof typeof statuses;
    note: string | null; createdAt: string }[];
  evidence: { id: string; name: string; kind: keyof typeof evidenceKinds; summary: string | null; size: number; createdAt: string }[];
  linkedDocuments: { id: string; name: string }[]; paymentDocuments: { id: string; paymentId: string; name: string }[];
  activity: List<Activity>; members: { id: string; name: string }[]; canManage: boolean; canOperate: boolean; aiEnabled: boolean;
  allowedStatuses: (keyof typeof statuses)[];
  resolution: { outcome: keyof typeof outcomes; note: string; agreedPaise: string | null; dueOn: string | null;
    createdAt: string; actorId: string } | null;
};
export type Brief = { facts: { invoiceNumber: string; caseNumber: number; reason: string; disputedPaise: string; evidenceCount: number };
  evidence: { id: string; name: string; kind: keyof typeof evidenceKinds; annotation: string | null }[];
  missing: (keyof typeof evidenceKinds)[]; checklist: string[];
  communication: { strategy: keyof typeof strategies; subject: string; body: string } };
