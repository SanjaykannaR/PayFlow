import { BadRequestException } from "@nestjs/common";
import { disputeCategories, disputeEvidenceKinds, disputePriorities, disputeStatuses } from "@payflow/db/schema";
import { amount, calendarDate, identifier, object, pagination, requiredText } from "../receivables/input.js";
import { reminderContent } from "../collections/reminder-input.js";

export const disputeOutcomes = ["agreement", "corrected", "payment_verified", "withdrawn", "other"] as const;
export const strategies = ["request_evidence", "clarify_position", "discuss_settlement"] as const;
export function choice<T extends readonly string[]>(raw: unknown, choices: T, label: string): T[number] {
  const picked = choices.find((value) => value === raw);
  if (!picked) throw new BadRequestException("Choose a valid " + label);
  return picked;
}
export function version(raw: unknown) {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw >= 2_147_483_647) {
    throw new BadRequestException("Choose a valid case version");
  }
  return raw;
}
const assignee = (raw: unknown) => raw == null || raw === "" ? null : requiredText(raw, "Team member", 160);
export function openInput(raw: unknown) {
  const v = object(raw, ["invoiceId", "reason", "amountPaise", "category", "priority", "assignee"]);
  return { invoiceId: identifier(v.invoiceId, "Invoice"), reason: requiredText(v.reason, "Dispute reason", 1000),
    amountPaise: v.amountPaise === undefined ? null : amount(v.amountPaise, "Disputed amount"),
    category: choice(v.category ?? "other", disputeCategories, "category"),
    priority: choice(v.priority ?? "normal", disputePriorities, "priority"), assignee: assignee(v.assignee) };
}

export function assignmentInput(raw: unknown) {
  const v = object(raw, ["version", "assignee", "priority"]);
  return { version: version(v.version), assignee: assignee(v.assignee), priority: choice(v.priority, disputePriorities, "priority") };
}

export function transitionInput(raw: unknown) {
  const v = object(raw, ["status", "note", "version", "outcome", "agreedPaise", "dueOn"]);
  const status = choice(v.status, disputeStatuses, "status");
  const outcome = v.outcome === undefined ? undefined : choice(v.outcome, disputeOutcomes, "resolution outcome");
  if ((outcome && status !== "resolved") ||
    (outcome !== "agreement" && (v.agreedPaise !== undefined || v.dueOn !== undefined))) {
    throw new BadRequestException("Enter settlement terms only for a negotiated resolution");
  }
  const resolution = outcome === "agreement" ? { outcome, agreedPaise: v.agreedPaise === "0" ? 0n : amount(v.agreedPaise, "Agreed amount"),
    dueOn: calendarDate(v.dueOn, "Settlement date") } : { outcome: outcome ?? "other", agreedPaise: null, dueOn: null };
  return { status, note: requiredText(v.note, "Transition note", 1000), version: v.version === undefined ? undefined : version(v.version), resolution };
}

export function evidenceInput(raw: unknown) {
  const v = object(raw, ["kind", "summary"]);
  return { kind: choice(v.kind, disputeEvidenceKinds, "evidence type"),
    summary: v.summary === undefined || v.summary === "" ? null : requiredText(v.summary, "Evidence annotation", 600) };
}

export function activityInput(raw: unknown) {
  const v = object(raw, ["kind", "body", "channel"]);
  const kind = choice(v.kind, ["note", "inbound", "outbound"] as const, "activity");
  if (kind === "note" && v.channel !== undefined) throw new BadRequestException("Use a channel for a communication record");
  const channel = kind === "note" ? null : choice(v.channel, ["email", "phone", "meeting", "other"] as const, "channel");
  return { kind, channel, body: requiredText(v.body, "Activity record", 4000) };
}

export function draftInput(raw: unknown) {
  const v = object(raw, ["subject", "body", "strategy"]);
  return { ...reminderContent({ subject: v.subject, body: v.body }), strategy: choice(v.strategy, strategies, "correspondence strategy") };
}

export function dashboardInput(query: Record<string, unknown>) {
  const v = object(query, ["status", "priority", "category", "search", "limit", "after"]);
  return { ...pagination(v.limit, v.after),
    status: choice(v.status ?? "active", ["active", "all", ...disputeStatuses] as const, "status"),
    priority: v.priority === undefined ? undefined : choice(v.priority, disputePriorities, "priority"),
    category: v.category === undefined ? undefined : choice(v.category, disputeCategories, "category"),
    search: v.search === undefined ? undefined : requiredText(v.search, "Search text", 100) };
}
