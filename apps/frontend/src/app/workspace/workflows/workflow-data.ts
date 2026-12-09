export const workflowPath = "/workspace/workflows";
export const workflowApi = (organization: string) => "/api/v1/orgs/" + organization + "/workflows";
export type Config = Record<string, string | number>;
export type Node = { kind: string; config: Config };
export type Definition = { name: string; trigger: Node; conditions: Node[]; steps: Node[] };
export type Field = { key: string; label: string; type: "number" | "choice" | "text" | "time" | "manager" | "money";
  min?: number; max?: number; choices?: string[]; emptyLabel?: string; default: string | number };
export type Options = Record<string, { label: string; fields: Field[] }>;
export type Catalog = { triggers: Options; conditions: Options; steps: Options; statuses: string[];
  managers: { id: string; name: string }[]; templates: { id: string; description: string; definition: Definition }[] };
export type Workflow = { id: string; name: string; trigger: string; version: number; active: boolean; nextAt: string | null; updatedAt: string };
export type SavedWorkflow = Workflow & { definition: Definition };
export type Execution = { id: string; status: string; version: number; createdAt: string; availableAt: string; finishedAt: string | null;
  error: string | null; approvalRequestId: string | null };
export type ExecutionDetail = Execution & { invoiceId: string | null; customerId: string | null; collectionRunId: string | null;
  log: { at: string; step: number; event: string; data?: Record<string, unknown> }[] };
export type PageOf<T> = { items: T[]; nextCursor: string | null };
export const executionStatuses: Record<string, string> = {
  queued: "Scheduled", running: "Running", waiting_approval: "Approval or delivery", succeeded: "Succeeded",
  skipped: "Skipped", failed: "Failed", cancelled: "Cancelled",
};
export const eventLabels: Record<string, string> = {
  conditions_matched: "Conditions matched", conditions_skipped: "Conditions skipped", ai_started: "AI drafting started",
  approval_requested: "Approval requested", delayed: "Delay scheduled", retry_scheduled: "Retry scheduled",
  succeeded: "Execution succeeded", failed: "Execution failed", cancelled: "Execution cancelled",
};
export const errors: Record<string, string> = {
  execution_timeout: "The execution exceeded its time limit.", ai_draft_unavailable: "The AI service did not save a draft after three attempts.",
  invoice_context_required: "This occurrence had no invoice.", invoice_ineligible_for_reminder: "The invoice was ineligible for a reminder.",
  authorization_changed: "A required organization permission changed.", action_ineligible: "A linked record was no longer eligible for this action.",
  step_error: "The step could not be completed.", approval_cancelled: "The approval was cancelled.", approval_rejected: "The approval was rejected.",
  approval_expired: "The approval expired.", approval_failed: "The approved action failed. Open the approval to review its outcome.",
  approval_timeout: "The workflow stopped waiting for approval.", delivery_uncertain: "Delivery could not be confirmed. Review the approval before retrying.",
  delivery_confirmation_timeout: "The approval handed off delivery, but no confirmation arrived in time.",
};
const valueLabels: Record<string, string> = {
  gt: "Greater than", gte: "Greater than or equal to", eq: "Equals", lt: "Less than", lte: "Less than or equal to",
  ne: "Does not equal", en: "English", ta: "Tamil", auto: "Based on payment history",
};
export const valueLabel = (value: string) => valueLabels[value] ?? value.replaceAll("_", " ").replace(/^./, (char) => char.toUpperCase());
export function describeNode(node: Node, options: Options, managers: Catalog["managers"]) {
  const option = options[node.kind];
  if (!option) return valueLabel(node.kind);
  const values = option.fields.map((field) => {
    const value = node.config[field.key];
    if (field.type === "manager") return value ? managers.find(({ id }) => id === value)?.name ?? "Unavailable manager" : field.emptyLabel;
    if (field.type === "money") return rupees(String(value));
    if (field.key === "minutes") return value + " min";
    if (field.key === "days") return value + " days";
    if (field.type === "time") return value + " IST";
    return field.type === "choice" ? valueLabel(String(value)) : String(value);
  });
  return [option.label, values.join(" · ")].filter(Boolean).join(" — ");
}
export const workflowDate = (value: string) => new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
}).format(new Date(value));
import { rupees } from "../invoices/receivables";

