export const actionPath = "/workspace/action-center";

export const categories = {
  overdue_invoice: "Overdue invoices", high_risk: "High-risk customers", upcoming_deadline: "Upcoming payment deadlines",
  pending_approval: "Pending AI approvals", unmatched_bank: "Unmatched bank transactions", broken_promise: "Broken payment promises",
  unresolved_dispute: "Unresolved disputes", cash_shortage: "Potential cash shortages", failed_automation: "Failed automations",
  workflow_task: "Workflow tasks",
};
export const priorities = { critical: "Critical", high: "High", medium: "Medium", routine: "Routine" };
export const statuses = { open: "Open", in_progress: "In progress", snoozed: "Snoozed", completed: "Completed",
  dismissed: "Dismissed", resolved: "Resolved" };
export const dueFilters = { overdue: "Past due", today: "Due today", week: "Next seven days" };
const sourceLabels: Record<string, string> = {
  invoice: "Invoices", risk: "Risk Intelligence", approval: "Approvals", legacy_reminder: "AI Collection",
  bank: "Reconciliation", promise: "Payment promises", dispute: "Disputes", cash: "Cash planning", cash_flow: "Cash Flow",
  follow_up: "AI Collection", failed_approval: "Approvals", delivery: "AI Collection", workflow: "Workflows",
};
export type Member = { id: string; name: string };
export type Task = {
  id: string; category: keyof typeof categories; priority: keyof typeof priorities; status: keyof typeof statuses;
  title: string; description: string; dueDate: string; source: string; resourceId: string; invoiceId: string | null;
  customerId: string | null; assignee: string | null; assignedName?: string | null; amountPaise: string | null;
  recommendedAction: string; aiRecommendation: string | null; priorityVersion: string;
};
export type TaskDetail = Task & {
  conditionActive: boolean; createdAt: string; updatedAt: string; snoozedUntil: string | null; version: number; episode: number;
  score: number; reasons: string[]; history: { id: string; action: string; actor: string | null; actorId: string | null;
    note: string | null; version: number; episode: number; createdAt: string; assignee: string | null; assignedName: string | null }[];
  canManage: boolean; canOperate: boolean; members: Member[]; today: string; viewer: string;
};
export type CashPlan = { source: "cash_flow" } | { cashPaise: string; outflowsPaise: string; inflowPaise: string; netReceiptsPaise: string;
  projectedPaise: string; fresh: boolean; updatedAt: string };
export type Notices = { unread: number; items: { id: string; taskId: string; kind: string; title: string; createdAt: string; readAt: string | null }[] };

export function actionTime(value: string) {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(value));
}

export function sourceFor(task: Task) {
  const invoice = "/workspace/invoices?invoice=" + task.invoiceId;
  const customer = "/workspace/customers/" + task.customerId;
  const href = ({
    invoice, risk: "/workspace/risk-intelligence/" + task.customerId, approval: "/workspace/approvals/" + task.resourceId,
    legacy_reminder: "/workspace/ai-collection?tab=drafts&draft=" + task.resourceId,
    bank: "/workspace/reconciliation?transaction=" + task.resourceId,
    promise: customer + "?tab=payment-promises", dispute: "/workspace/disputes/" + task.resourceId,
    cash: actionPath + "#cash-plan", cash_flow: "/workspace/cash-flow?days=7", follow_up: invoice + "#invoice-reminders",
    failed_approval: "/workspace/approvals/" + task.resourceId, delivery: invoice + "#invoice-reminders",
    workflow: "/workspace/workflows/" + task.resourceId + "?tab=history",
  } as Record<string, string>)[task.source];
  return { href, name: sourceLabels[task.source] ?? "Open record" };
}
