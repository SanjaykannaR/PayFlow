import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadGatewayException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import { and, drizzle, eq, sql } from "@payflow/db/queries";
import { disputeEvidence, disputeEvidenceKinds } from "@payflow/db/schema";
import { insightsEnabled } from "../analytics/overview-insights.js";
import { TenantAccess, type Identity, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { caseContext, findCase, requireCaseOperator, type Dispute } from "./dispute-queries.js";
import { strategies } from "./dispute-input.js";

type EvidenceKind = typeof disputeEvidenceKinds[number];
type Strategy = typeof strategies[number];
const expected: Record<Dispute["category"], EvidenceKind[]> = {
  invoice_amount: ["purchase_order", "contract"], quality: ["contract", "delivery", "email"],
  delivery: ["purchase_order", "delivery"], contract: ["contract", "purchase_order"], already_paid: ["payment", "email"],
  documentation: ["purchase_order", "delivery", "email"], refusal: ["contract", "delivery", "email"], other: ["email"],
};
const checklist = {
  verify_invoice: "Reconcile the invoice, agreed terms, receipts, and outstanding principal.",
  review_evidence: "Verify dates and provenance for the supporting records and request any missing evidence.",
  confirm_customer_position: "Confirm the customer's written position and record any points of agreement.",
  obtain_internal_approval: "Record the proposed next step and obtain the appropriate internal approval.",
  verify_statutory_eligibility: "Review current official criteria and verify supplier eligibility before considering a statutory reference.",
};
const messages: Record<Strategy, string> = {
  request_evidence: "Could you share the supporting records or details relevant to the issue so we can check them against our records?",
  clarify_position: "Could you confirm your understanding of the issue and tell us which details you would like us to review?",
  discuss_settlement: "Would you be available to discuss the open points and confirm whether there is a mutually acceptable way forward?",
};
type Signals = { category: Dispute["category"]; status: Dispute["status"]; evidence: { slot: number; kind: EvidenceKind }[];
  missing: EvidenceKind[]; options: (keyof typeof checklist)[] };
type Selections = { evidence: number[]; missing: EvidenceKind[]; checklist: (keyof typeof checklist)[]; strategy: Strategy };

export function validateSelections(raw: unknown, signals: Signals): Selections | null {
  if (!raw || typeof raw !== "object") return null;
  const possible = raw as Partial<Selections>;
  const allowed = <T>(list: unknown, options: T[], max: number): list is T[] =>
    Array.isArray(list) && list.length <= max && new Set(list).size === list.length && list.every((item) => options.includes(item));
  if (!allowed(possible.evidence, signals.evidence.map(({ slot }) => slot), 8)
    || !allowed(possible.missing, signals.missing, 7)
    || !allowed(possible.checklist, signals.options, 5) || !possible.checklist.length
    || !strategies.some((strategy) => strategy === possible.strategy)) return null;
  return possible as Selections;
}

async function evidenceFor(tx: Transaction, org: string, id: string, invoice: string) {
  const attached = await tx.select({ id: disputeEvidence.id, name: disputeEvidence.name, kind: disputeEvidence.kind, annotation: disputeEvidence.summary })
    .from(disputeEvidence).where(and(eq(disputeEvidence.organizationId, org), eq(disputeEvidence.disputeId, id)))
    .orderBy(disputeEvidence.createdAt, disputeEvidence.id);
  const { rows: linked } = await tx.execute<typeof attached[number]>(sql`
    select id,name,'invoice' as kind,null as annotation from payflow.invoice_documents
    where organization_id=${org} and invoice_id=${invoice}
    union all
    select distinct e.id,e.name,'payment' as kind,null as annotation from payflow.payment_evidence e
    join payflow.payment_allocations p on p.organization_id=e.organization_id and p.payment_id=e.payment_id
    where e.organization_id=${org} and p.invoice_id=${invoice}
    order by kind,id limit 25`);
  return [...attached, ...linked];
}

export class DisputeAssistant {
  private readonly access: TenantAccess;
  private readonly db: ReturnType<typeof drizzle>;
  constructor(identity: Identity, private readonly request: typeof fetch = fetch) {
    this.access = new TenantAccess(identity);
    this.db = drizzle(identity.pool);
  }

  async generate(headers: IncomingMessage["headers"], org: string, id: string) {
    const context = await this.access.within(headers, org, "member_write", async (tx, actor) => {
      const dispute = await findCase(tx, org, id);
      await requireCaseOperator(tx, dispute, actor);
      if (!insightsEnabled()) throw new ServiceUnavailableException("The dispute assistant is unavailable");
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"dispute-assistant:" + org},0))`);
      const { rows } = await tx.execute(sql`select 1 from payflow.audit_events where organization_id=${org}
        and action='dispute.assistant_started' and created_at>clock_timestamp()-interval '30 seconds' limit 1`);
      if (rows.length) throw new HttpException("Wait before requesting another dispute brief", 429);
      const invoice = await caseContext(tx, org, id);
      const documents = await evidenceFor(tx, org, id, dispute.invoiceId);
      const types = new Set(documents.map(({ kind }) => kind));
      const needed: EvidenceKind[] = ["invoice", ...expected[dispute.category]];
      const signals: Signals = { category: dispute.category, status: dispute.status,
        evidence: documents.map(({ kind }, slot) => ({ kind, slot })),
        missing: needed.filter((kind) => !types.has(kind)), options: Object.keys(checklist) as Signals["options"] };
      const run = randomUUID();
      await recordEvent(tx, { organizationId: org, actorId: actor, action: "dispute.assistant_started", resourceId: id,
        metadata: { run, caseVersion: String(dispute.version) } });
      return { run, actor, invoice, dispute, documents, signals };
    });
    let suggestions: Selections | null = null;
    try {
      const endpoint = new URL("/internal/disputes/assist", process.env.COLLECTIONS_AI_URL ?? "http://127.0.0.1:8000");
      const response = await this.request(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
        headers: { Authorization: "Bearer " + process.env.OVERVIEW_INSIGHTS_SECRET, "Content-Type": "application/json" },
        body: JSON.stringify(context.signals) });
      if (response.ok) suggestions = validateSelections(await response.json(), context.signals);
    } catch {
      // Audit outcome without retaining model output or credentials.
    }
    await this.db.transaction((tx) => recordEvent(tx, { organizationId: org, actorId: context.actor, resourceId: id,
      action: suggestions ? "dispute.assistant_completed" : "dispute.assistant_failed", metadata: { run: context.run } }));
    return this.access.within(headers, org, "read", async (tx, actor) => {
      const live = await findCase(tx, org, id);
      await requireCaseOperator(tx, live, actor);
      if (!suggestions) throw new BadGatewayException("The dispute assistant could not generate a grounded brief");
      if (live.version !== context.dispute.version) throw new HttpException("The case changed. Generate a new brief.", 409);
      const currentInvoice = await caseContext(tx, org, id);
      const documents = await evidenceFor(tx, org, id, live.invoiceId);
      if (currentInvoice.balancePaise !== context.invoice.balancePaise || documents.length !== context.documents.length ||
        documents.some((document, index) => document.id !== context.documents[index].id)) {
        throw new HttpException("The balance or evidence changed. Generate a new brief.", 409);
      }
      const picked = suggestions;
      const invoice = context.invoice.invoiceNumber.replace(/[\r\n\u0000-\u001f]/g, " ");
      const subject = ("Review of invoice " + invoice).slice(0, 200);
      return { caseVersion: live.version, evidence: picked.evidence.map((slot) => context.documents[slot]),
        missing: picked.missing, checklist: picked.checklist.map((item) => checklist[item]),
        facts: { invoiceNumber: invoice, caseNumber: context.dispute.caseNumber, reason: context.dispute.reason,
          disputedPaise: context.invoice.exposurePaise, evidenceCount: context.documents.length },
        communication: { strategy: picked.strategy, subject,
          body: "Hello,\n\nWe are reviewing the issue raised on invoice " + invoice + ". " + messages[picked.strategy] +
            "\n\nThank you,\nAccounts receivable" } };
    }, { isolationLevel: "repeatable read" });
  }
}
