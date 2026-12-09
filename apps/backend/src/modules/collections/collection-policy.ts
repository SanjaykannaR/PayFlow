import { BadRequestException, ConflictException } from "@nestjs/common";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { auditEvents, customers, reminderDrafts, type collectionRuns } from "@payflow/db/schema";
import { daysBetween } from "../analytics/receivables-summary.js";
import type { Transaction } from "../identity/tenant-access.js";
import { datePlusDays } from "../invoices/invoice-input.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { object } from "../receivables/input.js";
import { evidenceFor, tenantThresholds } from "../risk/risk-assessment.js";
import { calculateRisk, riskVersion } from "../risk/risk-engine.js";
import { submitApproval } from "../approvals/approval-store.js";

export type Language = "en" | "ta";
type Tone = "friendly" | "polite" | "firm" | "formal";
type Run = typeof collectionRuns.$inferSelect;
type Draft = typeof reminderDrafts.$inferSelect;
export const todayUtc = () => new Date().toISOString().slice(0, 10);

export function reminderLanguage(value: unknown): Language {
  if (value === "ta" || value === "en") return value;
  throw new BadRequestException("Choose English or Tamil");
}

export async function assignedContext(tx: Transaction, run: Pick<Run, "organizationId" | "invoiceId">) {
  const { organizationId: org, invoiceId } = run;
  const invoice = await findInvoice(tx, org, invoiceId, true);
  const [customer] = await tx.select({ name: customers.name, email: customers.email,
    archivedAt: customers.archivedAt, preference: customers.collectionPreference }).from(customers)
    .where(and(eq(customers.organizationId, org), eq(customers.id, invoice.customerId))).for("share");
  const { rows: [dispute] } = await tx.execute(sql`select id from payflow.disputes where organization_id=${org}
    and invoice_id=${invoiceId} and status in (${activeDisputeStatusSql}) limit 1`);
  const eligibility = invoice.status !== "issued" ? "unissued" : invoice.balancePaise <= 0n ? "paid" :
    dispute ? "disputed" : customer.archivedAt || customer.preference !== "email" ? "collections_paused" :
    customer.email ? "eligible" : "missing_recipient";
  return { invoice, customer, eligibility };
}

export async function collectionRisk(tx: Transaction, org: string, customer: string, today: string) {
  const { invoices, promises } = await evidenceFor(tx, org, customer, today);
  const assessment = calculateRisk(invoices, promises, today, await tenantThresholds(tx, org));
  return { version: riskVersion, behavior: assessment.behavior, result: assessment.result };
}

export function collectionTone(dueIn: number, history: { late: number; settled: number }): Tone {
  if (dueIn >= 0) return "friendly";
  if (dueIn <= -31) return "formal";
  if (history.late >= 2 && history.late * 2 >= history.settled) return "firm";
  return "polite";
}

export async function collectionPromises(tx: Transaction, org: string, customer: string, today: string) {
  const { rows: [result] } = await tx.execute<{ nextOn: string | null; open: number; missed: number }>(sql`
    select min(due_date) filter (where status='open' and due_date>=${today})::text as "nextOn",
      count(*) filter (where status='open' and due_date>=${today})::int as open,
      count(*) filter (where (status='open' and due_date<${today}) or (status='kept' and resolved_on>due_date))::int as missed
    from payflow.payment_promises where organization_id=${org} and customer_id=${customer}
  `);
  return result;
}

export async function communicationHistory(tx: Transaction, org: string, customer: string) {
  const { rows } = await tx.execute<{ date: Date; status: string; language: Language; tone: Tone | null }>(sql`
    select l.updated_at as date,l.status,r.language,d.tone from payflow.reminder_deliveries l
    join payflow.reminder_approvals a on a.organization_id=l.organization_id and a.id=l.approval_id
    join payflow.reminder_drafts d on d.organization_id=a.organization_id and d.id=a.draft_id
    join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
    join payflow.invoices i on i.organization_id=r.organization_id and i.id=r.invoice_id
    where i.organization_id=${org} and i.customer_id=${customer} order by l.updated_at desc,l.id limit 8
  `);
  return { items: rows };
}

export const managedTools = [
  "get_overdue_invoices", "get_invoice_details", "get_customer_payment_history", "get_customer_risk_assessment",
  "get_communication_history", "get_payment_promises", "create_reminder_draft", "create_approval_request",
] as const;

const templates = {
  en: {
    hello: (name: string) => "Hello " + name + ",",
    subject: (number: string) => "Payment reminder for invoice " + number,
    facts: (number: string, balance: string, due: string) => "Invoice " + number + " has an outstanding balance of INR " + balance + ". The due date is " + due + ".",
    friendly: "This is a friendly reminder ahead of the payment date.",
    polite: "Please let us know when we can expect payment.",
    firm: "Please confirm a payment date so we can plan the next steps.",
    formal: "Please review this overdue balance and confirm the expected payment date in writing.",
    documents: "If you need a copy of the invoice or have questions, please reply to this email.",
    standard: "If payment has already been arranged, thank you.",
    close: "Thank you,\nAccounts receivable",
  },
  ta: {
    hello: (name: string) => "வணக்கம் " + name + ",",
    subject: (number: string) => "விலைப்பட்டியல் " + number + " — பணம் செலுத்த நினைவூட்டல்",
    facts: (number: string, balance: string, due: string) => "விலைப்பட்டியல் " + number + "க்கான நிலுவைத் தொகை INR " + balance + ". பணம் செலுத்த வேண்டிய தேதி " + due + ".",
    friendly: "பணம் செலுத்த வேண்டிய தேதி நெருங்குவதால் அன்புடன் நினைவூட்டுகிறோம்.",
    polite: "எப்போது பணம் செலுத்த முடியும் என்பதைத் தெரிவித்தால் உதவியாக இருக்கும்.",
    firm: "அடுத்த நடவடிக்கைகளைத் திட்டமிட, பணம் செலுத்தும் தேதியை உறுதிப்படுத்தவும்.",
    formal: "காலக்கெடு கடந்த நிலுவைத் தொகையைச் சரிபார்த்து, பணம் செலுத்தும் தேதியை எழுத்துப்பூர்வமாக உறுதிப்படுத்தவும்.",
    documents: "விலைப்பட்டியலின் நகல் தேவைப்பட்டாலோ கேள்விகள் இருந்தாலோ இந்த மின்னஞ்சலுக்குப் பதிலளிக்கவும்.",
    standard: "ஏற்கனவே பணம் செலுத்த ஏற்பாடு செய்திருந்தால் நன்றி.",
    close: "நன்றி,\nபெறத்தக்க கணக்குகள் குழு",
  },
} as const;

export function draftPlan(args: unknown, tone: Tone) {
  const input = object(args, ["tone", "variant", "followUpDays"]);
  if (input.tone !== tone || (input.variant !== "standard" && input.variant !== "documents")
    || typeof input.followUpDays !== "number" || !Number.isInteger(input.followUpDays) || input.followUpDays < 1 || input.followUpDays > 14) {
    throw new BadRequestException("Choose an eligible reminder plan and follow-up interval");
  }
  return { tone, variant: input.variant, followUpDays: input.followUpDays } as const;
}

export function renderReminder(language: Language, plan: ReturnType<typeof draftPlan>, customer: string,
  invoice: { number: string; dueDate: string; balancePaise: bigint }, today: string, promiseOn: string | null) {
  const words = templates[language];
  const plain = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  const number = plain(invoice.number);
  const balance = String(invoice.balancePaise / 100n) + "." + String(invoice.balancePaise % 100n).padStart(2, "0");
  const recommendation = datePlusDays(today, plan.followUpDays);
  const floor = [recommendation, datePlusDays(invoice.dueDate, 1), promiseOn ? datePlusDays(promiseOn, 1) : recommendation].sort().at(-1)!;
  return {
    subject: words.subject(number),
    body: [words.hello(plain(customer)), words.facts(number, balance, invoice.dueDate), words[plan.tone], words[plan.variant], words.close].join("\n\n"),
    recommendedOn: floor,
  };
}

export async function requestDraftApproval(tx: Transaction, run: Run, draft: Draft, workflow = false) {
  const center = draft.balanceAtDraft === null ? null : await submitApproval(tx, run.organizationId, run.actorId, {
    type: draft.tone === "formal" ? "formal_communication" : "reminder", resourceId: draft.id,
  }, { sourceKey: "reminder:" + draft.id + ":" + draft.revision, agentRunId: run.id, workflow });
  const [current] = await tx.update(reminderDrafts).set({ approvalRequestedAt: sql`clock_timestamp()` })
    .where(and(eq(reminderDrafts.organizationId, run.organizationId), eq(reminderDrafts.id, draft.id),
      sql`${reminderDrafts.approvalRequestedAt} is null`)).returning({ id: reminderDrafts.id });
  if (current) await recordEvent(tx, { organizationId: run.organizationId, actorId: run.actorId,
    resourceId: draft.id, action: "collections.approval_requested", metadata: { revision: String(draft.revision), runId: run.id } });
  return { draftId: draft.id, revision: draft.revision, state: "pending", approvalRequestId: center?.approvalRequestId };
}

export async function recoverDraftApproval(tx: Transaction, run: Run, draft: Draft) {
  try { await tx.transaction((savepoint) => requestDraftApproval(savepoint, run, draft)); }
  catch (error) {
    if (!(error instanceof ConflictException)) throw error;
    return false;
  }
  return true;
}

export async function requestDisputeReview(tx: Transaction, run: Run) {
  const [prior] = await tx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.organizationId, run.organizationId),
    eq(auditEvents.resourceId, run.id), eq(auditEvents.action, "collections.dispute_review_requested"))).limit(1);
  if (!prior) await recordEvent(tx, { organizationId: run.organizationId, actorId: run.actorId,
    resourceId: run.id, action: "collections.dispute_review_requested", metadata: { invoiceId: run.invoiceId } });
  const { rows: [dispute] } = await tx.execute<{ id: string }>(sql`select id from payflow.disputes
    where organization_id=${run.organizationId} and invoice_id=${run.invoiceId} and status in (${activeDisputeStatusSql}) limit 1`);
  const center = dispute ? await tx.transaction((savepoint) => submitApproval(savepoint, run.organizationId, run.actorId,
    { type: "dispute_escalation", resourceId: dispute.id, reason: "Review the unresolved dispute before collections." },
    { sourceKey: "agent-dispute:" + dispute.id, agentRunId: run.id })).catch(async (error: unknown) => {
    if (!(error instanceof ConflictException)) throw error;
    const { rows: [existing] } = await tx.execute<{ approvalRequestId: string }>(sql`select id as "approvalRequestId"
      from payflow.approval_requests where organization_id=${run.organizationId} and type='dispute_escalation'
      and resource_id=${dispute.id} and status in ('pending','changes_requested','approved','executing')`);
    return existing;
  }) : null;
  return { state: "dispute_review", approvalRequestId: center?.approvalRequestId };
}

export async function hasRecentDraft(tx: Transaction, run: Pick<Run, "organizationId" | "invoiceId">, recipient: string, balance: bigint) {
  const { rows } = await tx.execute(sql`
    select d.id from payflow.reminder_drafts d join payflow.collection_runs r on r.organization_id=d.organization_id and r.id=d.run_id
    where r.organization_id=${run.organizationId} and r.invoice_id=${run.invoiceId} and d.recipient=${recipient}
      and (d.balance_at_draft is null or d.balance_at_draft=${String(balance)}::bigint)
      and not exists(select 1 from payflow.disputes h where h.organization_id=r.organization_id and h.invoice_id=r.invoice_id
        and h.created_at>=r.created_at)
      and d.created_at>clock_timestamp()-interval '72 hours' limit 1`);
  return rows.length > 0;
}

export async function preventDuplicateDraft(tx: Transaction, run: Run, recipient: string, balance: bigint) {
  if (await hasRecentDraft(tx, run, recipient, balance)) {
    throw new ConflictException("This invoice already has a recent reminder draft. Review the existing draft.");
  }
}
