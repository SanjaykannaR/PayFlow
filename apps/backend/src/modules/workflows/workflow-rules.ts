import { BadRequestException } from "@nestjs/common";
import { disputeStatuses } from "@payflow/db/schema";
import { dateInIndia } from "../action-center/action-policy.js";
import { object, requiredText } from "../receivables/input.js";

const option = (label: string, fields: Field[] = []) => ({ label, fields });
type Field = { key: string; label: string; type: "number" | "choice" | "text" | "time" | "manager" | "money";
  min?: number; max?: number; choices?: string[]; emptyLabel?: string; default: string | number };
const integerField = (key: string, label: string, min: number, max: number, initial: number): Field =>
  ({ key, label, type: "number", min, max, default: initial });
const choice = (key: string, label: string, choices: string[]): Field =>
  ({ key, label, type: "choice", choices, default: choices[0] });
const title: Field = { key: "title", label: "Title", type: "text", max: 120, default: "Review receivables" };
const language = choice("language", "Language", ["en", "ta"]);

export const triggers = {
  invoice_created: option("Invoice created"),
  invoice_due_soon: option("Invoice due date approaching", [integerField("days", "Days before due date", 0, 90, 7)]),
  invoice_overdue: option("Invoice becomes overdue", [integerField("days", "Trigger on overdue day", 1, 365, 1)]),
  payment_received: option("Payment received"),
  risk_changed: option("Customer risk score changes"),
  promise_missed: option("Payment promise missed"),
  dispute_created: option("Dispute created"),
  daily: option("Daily schedule", [{ key: "time", label: "Time (IST)", type: "time", default: "09:00" }]),
  weekly: option("Weekly schedule", [choice("weekday", "Day", ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]),
    { key: "time", label: "Time (IST)", type: "time", default: "09:00" }]),
};
export const steps = {
  generate_reminder: option("Generate AI reminder", [language, choice("tone", "Tone", ["auto", "formal"])]),
  request_approval: option("Request approval and send approved reminder",
    [{ key: "manager", label: "Finance manager", type: "manager", default: "", emptyLabel: "Any owner or admin" }]),
  create_task: option("Create Action Center task", [title]),
  notify_manager: option("Notify finance manager", [title,
    { key: "manager", label: "Finance manager", type: "manager", default: "", emptyLabel: "All owners and admins" }]),
  recalculate_risk: option("Recalculate risk"),
  schedule_follow_up: option("Schedule follow-up", [integerField("days", "Days until follow-up", 1, 30, 3), language]),
  generate_report: option("Generate internal receivables report", [title]),
  delay: option("Wait", [integerField("minutes", "Delay in minutes", 1, 43_200, 60)]),
};
const numericOps = ["gt", "gte", "eq", "lt", "lte", "ne"];
const enumCondition = (label: string, choices: string[]) => option(label,
  [choice("operator", "Comparison", ["eq", "ne"]), choice("value", label, choices)]);
const numberCondition = (label: string) => option(label,
  [choice("operator", "Comparison", numericOps), integerField("value", label, 0, 1_000_000, 0)]);
export const conditions = {
  outstandingPaise: option("Outstanding amount", [choice("operator", "Comparison", numericOps),
    { key: "value", label: "Amount (₹)", type: "money", default: "2500000" }]),
  daysOverdue: numberCondition("Days overdue"),
  riskCategory: enumCondition("Customer risk category", ["low", "medium", "high", "insufficient"]),
  invoiceStatus: enumCondition("Invoice status", ["draft", "issued", "partially_paid", "paid", "cancelled", "written_off"]),
  customerCategory: enumCondition("Customer category", ["standard", "priority", "strategic"]),
  settledPayments: numberCondition("Payment history · settled invoices"),
  latePayments: numberCondition("Payment history · late settlements"),
  disputeStatus: enumCondition("Dispute status", ["none", ...disputeStatuses]),
};
type Node<K> = { kind: K; config: Record<string, string | number> };
export type Trigger = Node<keyof typeof triggers>;
export type Step = Node<keyof typeof steps>;
type Condition = Node<keyof typeof conditions>;
export type Definition = { name: string; trigger: Trigger; conditions: Condition[]; steps: Step[] };
export type Facts = Partial<Record<keyof typeof conditions, string | number>>;

const overdue: Definition = {
  name: "Formal overdue reminder",
  trigger: { kind: "invoice_overdue", config: { days: 16 } },
  conditions: [
    { kind: "daysOverdue", config: { operator: "gt", value: 15 } },
    { kind: "outstandingPaise", config: { operator: "gt", value: "2500000" } },
  ],
  steps: [{ kind: "generate_reminder", config: { language: "en", tone: "formal" } },
    { kind: "request_approval", config: { manager: "" } }],
};
export const templates = [
  { id: "formal-overdue", description: "Draft a formal reminder after 15 overdue days when the balance exceeds ₹25,000.", definition: overdue },
  { id: "weekly-receivables", description: "Save an internal receivables report every Monday morning.", definition: {
    name: "Monday receivables report", trigger: { kind: "weekly", config: { weekday: "Monday", time: "09:00" } },
    conditions: [], steps: [{ kind: "generate_report", config: { title: "Weekly receivables" } }],
  } satisfies Definition },
  { id: "high-risk", description: "Open a review task when a customer's updated risk category is high.", definition: {
    name: "High-risk review", trigger: { kind: "risk_changed", config: {} },
    conditions: [{ kind: "riskCategory", config: { operator: "eq", value: "high" } }],
    steps: [{ kind: "create_task", config: { title: "Review high-risk customer" } }],
  } satisfies Definition },
];

function valueFor(field: Field, value: unknown): string | number {
  switch (field.type) {
    case "number":
      if (typeof value === "number" && Number.isInteger(value) && value >= field.min! && value <= field.max!) return value;
      break;
    case "choice":
      if (typeof value === "string" && field.choices!.includes(value)) return value;
      break;
    case "time":
      if (typeof value === "string" && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) return value;
      break;
    case "money":
      if (typeof value === "string" && /^(0|[1-9][0-9]{0,14})$/.test(value)) return value;
      break;
    case "manager":
      if (value === "" && field.key === "manager") return value;
      return requiredText(value, field.label, 160);
    case "text": return requiredText(value, field.label, field.max!);
  }
  throw new BadRequestException("Enter a valid value for " + field.label);
}

function node<K extends string>(raw: unknown, catalog: Record<K, { fields: Field[] }>): Node<K> {
  const { kind, config } = object(raw, ["kind", "config"]);
  if (typeof kind !== "string" || !Object.hasOwn(catalog, kind)) throw new BadRequestException("Unsupported workflow node");
  const fields = catalog[kind as K].fields;
  const values = object(config, fields.map(({ key }) => key));
  return { kind: kind as K, config: Object.fromEntries(fields.map((field) => [field.key, valueFor(field, values[field.key])])) };
}

export function definitionInput(raw: unknown): Definition {
  const input = object(raw, ["name", "trigger", "conditions", "steps"]);
  const name = requiredText(input.name, "Name", 120);
  const trigger = node(input.trigger, triggers);
  if (!Array.isArray(input.conditions) || input.conditions.length > 12 || !Array.isArray(input.steps) ||
    !input.steps.length || input.steps.length > 16) throw new BadRequestException("Use up to 12 conditions and 1 to 16 steps");
  const filters = input.conditions.map((condition) => node(condition, conditions));
  const sequence = input.steps.map((step) => node(step, steps));
  const kinds = sequence.map(({ kind }) => kind);
  const draft = kinds.indexOf("generate_reminder");
  const approval = kinds.indexOf("request_approval");
  const orgOnly = trigger.kind === "daily" || trigger.kind === "weekly";
  const invoiceTrigger = ["invoice_created", "invoice_due_soon", "invoice_overdue", "payment_received", "dispute_created"].includes(trigger.kind);
  if (orgOnly && filters.length) throw new BadRequestException("A scheduled run has organization context only");
  if (!invoiceTrigger && filters.some(({ kind }) => ["daysOverdue", "invoiceStatus", "disputeStatus"].includes(kind))) {
    throw new BadRequestException("An invoice condition requires an invoice trigger");
  }
  if (kinds.every((kind) => kind === "delay") || kinds.at(-1) === "delay" ||
    sequence.reduce((sum, step) => sum + (step.kind === "delay" ? Number(step.config.minutes) : 0), 0) > 43_200) {
    throw new BadRequestException("End with an action and limit combined delays to 30 days");
  }
  if (draft !== kinds.lastIndexOf("generate_reminder") || approval !== kinds.lastIndexOf("request_approval") ||
    (approval >= 0 && (draft < 0 || approval <= draft || approval !== kinds.length - 1))) {
    throw new BadRequestException("Use one reminder and place its approval last");
  }
  if ((draft >= 0 || kinds.includes("schedule_follow_up")) && !invoiceTrigger) {
    throw new BadRequestException("Reminders and follow-ups require an invoice trigger");
  }
  if (kinds.includes("recalculate_risk") && (orgOnly || trigger.kind === "risk_changed")) {
    throw new BadRequestException("Recalculate risk from a customer-related trigger other than risk score changes");
  }
  return { name, trigger, conditions: filters, steps: sequence };
}

export function syntheticFacts(raw: unknown) {
  const values = object(raw, Object.keys(conditions));
  return Object.fromEntries(Object.entries(values).map(([key, value]) =>
    [key, valueFor(conditions[key as keyof Facts].fields[1], value)])) as Facts;
}

export function evaluate(definition: Definition, facts: Facts) {
  return definition.conditions.map(({ kind, config }) => {
    const current = facts[kind];
    const value = config.value;
    if (current === undefined) return false;
    const order = kind === "outstandingPaise" ? (BigInt(current) > BigInt(value) ? 1 : BigInt(current) < BigInt(value) ? -1 : 0)
      : current === value ? 0 : current > value ? 1 : -1;
    switch (config.operator) {
      case "gt": return order > 0;
      case "gte": return order >= 0;
      case "lt": return order < 0;
      case "lte": return order <= 0;
      case "ne": return order !== 0;
      default: return order === 0;
    }
  });
}

export function preview(definition: Definition, facts: Facts) {
  const matches = evaluate(definition, facts);
  return { matches, matched: matches.every(Boolean), plan: matches.every(Boolean) ? definition.steps.map((step) =>
    ({ ...step, label: steps[step.kind].label })) : [] };
}

const dayMs = 86_400_000;
export function nextOccurrence(trigger: Trigger, from: Date): Date | null {
  if (trigger.kind !== "daily" && trigger.kind !== "weekly") return null;
  const first = new Date(dateInIndia(from) + "T" + trigger.config.time + ":00+05:30");
  if (trigger.kind === "weekly") {
    const [dayField] = triggers.weekly.fields;
    const target = (dayField.choices!.indexOf(String(trigger.config.weekday)) + 1) % 7;
    const today = new Date(dateInIndia(from) + "T00:00Z").getUTCDay();
    first.setTime(first.getTime() + ((target - today + 7) % 7) * dayMs);
  }
  return first > from ? first : new Date(first.getTime() + (trigger.kind === "weekly" ? 7 : 1) * dayMs);
}
