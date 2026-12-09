import { actionCategories, actionPriorities, actionStatuses } from "@payflow/db/schema";
import { BadRequestException } from "@nestjs/common";
import { daysBetween } from "../analytics/receivables-summary.js";
import { calendarDate, object, pagination, requiredText } from "../receivables/input.js";

export type Category = typeof actionCategories[number];
export type Priority = typeof actionPriorities[number];
export type Status = typeof actionStatuses[number];

export const openStatuses = ["open", "in_progress"] as const;
export const restricted = new Set<Category>(["pending_approval", "failed_automation", "cash_shortage"]);
export const priorityVersion = "action-priority-v1";
const indiaDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
export const dateInIndia = (value = new Date()) => indiaDate.format(value);

const bases: Record<Category, number> = {
  overdue_invoice: 30, high_risk: 42, upcoming_deadline: 18, pending_approval: 35,
  unmatched_bank: 22, broken_promise: 45, unresolved_dispute: 44, cash_shortage: 70, failed_automation: 48, workflow_task: 30,
};
export const operations: Record<Category, readonly [string, string]> = {
  overdue_invoice: ["Review the outstanding balance and prepare a payment follow-up.",
    "Check recent receipts and unresolved disputes before preparing a reminder."],
  high_risk: ["Review the latest risk factors and prioritize the outstanding invoices.",
    "Review payment terms and whether a payment plan is appropriate."],
  upcoming_deadline: ["Confirm the billing contact has the invoice and payment instructions.",
    "Check for scheduled receipts or payment promises before preparing a reminder."],
  pending_approval: ["Review the proposed action and supporting evidence in Approvals.",
    "Check the current invoice and customer context before deciding."],
  unmatched_bank: ["Review the bank reference, amount, and transaction direction.",
    "Check eligible payment matches for credits and verify the purpose of a debit before excluding it."],
  broken_promise: ["Verify whether the promised payment has arrived.",
    "Review the original commitment and prepare a revised follow-up for approval."],
  unresolved_dispute: ["Review the open dispute and identify the information needed to progress it.",
    "Coordinate with the case owner and resolve the dispute before ordinary collection outreach."],
  cash_shortage: ["Review near-term outflows and confirm available cash.",
    "Check which expected receipts are reliable and review the timing of planned outflows."],
  failed_automation: ["Inspect the execution outcome and decide whether to retry through the source workflow.",
    "Verify the underlying condition and any delivery outcome before taking a manual action."],
  workflow_task: ["Review the workflow execution and its related records.",
    "Record the outcome on the task after completing the review."],
};

export function actionPriority(category: Category, dueDate: string, today: string, value: string | null, risk: string | null, urgent: boolean) {
  const days = daysBetween(today, dueDate);
  const time = days < 0 ? 12 + Math.min(22, Math.floor(-days / 2)) : days === 0 ? 14 : days <= 3 ? 8 : 0;
  const paise = BigInt(value ?? "0");
  const amount = paise >= 10_000_000n ? 18 : paise >= 1_000_000n ? 12 : paise >= 100_000n ? 7 : 0;
  const riskPoints = risk === "high" ? 16 : risk === "medium" ? 8 : 0;
  const score = Math.min(100, bases[category] + time + amount + riskPoints + (urgent ? 12 : 0));
  const priority: Priority = score >= 75 ? "critical" : score >= 55 ? "high" : score >= 35 ? "medium" : "routine";
  const reasons = ["Condition severity"];
  if (time) reasons.push(days < 0 ? "Past due" : days === 0 ? "Due today" : "Due within three days");
  if (amount) reasons.push("Financial exposure");
  if (riskPoints) reasons.push(risk === "high" ? "High customer risk" : "Medium customer risk");
  if (urgent) reasons.push("Source flagged for urgent review");
  return { score, priority, reasons };
}

function choice<T extends readonly string[]>(value: unknown, options: T, name: string): T[number] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !options.includes(value)) throw new BadRequestException("Choose a valid " + name);
  return value;
}

export function actionFilters(query: Record<string, unknown>) {
  const status = choice(query.status, ["active", "all", ...actionStatuses] as const, "status") ?? "active";
  const priority = choice(query.priority, actionPriorities, "priority");
  const category = choice(query.category, actionCategories, "category");
  const due = choice(query.due, ["overdue", "today", "week"] as const, "due date filter");
  const assignee = query.assignee === undefined ? undefined : requiredText(query.assignee, "Assignee", 160);
  return { status, priority, category, due, assignee, ...pagination(query.limit, query.after) };
}

export function actionChange(raw: unknown) {
  const { kind, version, assignee, until, reason } = object(raw, ["kind", "version", "assignee", "until", "reason"]);
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) throw new BadRequestException("Choose a current task version");
  switch (kind) {
    case "assign":
      object(raw, ["kind", "version", "assignee"]);
      return { kind, version, assignee: requiredText(assignee, "Assignee", 160) } as const;
    case "start": case "complete":
      object(raw, ["kind", "version"]);
      return { kind, version } as const;
    case "snooze":
      object(raw, ["kind", "version", "until"]);
      return { kind, version, until: calendarDate(until, "Snooze date") } as const;
    case "dismiss":
      object(raw, ["kind", "version", "reason"]);
      return { kind, version, reason: requiredText(reason, "Dismissal reason", 500) } as const;
    default: throw new BadRequestException("Choose a supported task action");
  }
}

export function cashPlanInput(raw: unknown) {
  const { cashPaise, outflowsPaise } = object(raw, ["cashPaise", "outflowsPaise"]);
  function paise(value: unknown, label: string) {
    if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,14})$/.test(value)) throw new BadRequestException(label + " must be a nonnegative paise amount");
    return value;
  }
  return { cashPaise: paise(cashPaise, "Available cash"), outflowsPaise: paise(outflowsPaise, "Planned outflows") };
}
