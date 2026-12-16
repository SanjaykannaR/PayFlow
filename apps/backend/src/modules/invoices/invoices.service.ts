import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, asc, desc, eq, gt, sql } from "@payflow/db/queries";
import { customers, disputes, invoiceCredits, invoiceDocuments, invoiceItems, invoiceNumberSequences, invoices, type activeDisputeStatuses,
  organizations, organizationPreferences } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import { datePlusDays, taxComponents, type invoiceDirectory, type invoiceInput } from "./invoice-input.js";
import { assessInvoiceRisk, daysBetween } from "../analytics/receivables-summary.js";

type Headers = IncomingMessage["headers"];
type Invoice = typeof invoices.$inferSelect;
type ActiveDispute = typeof activeDisputeStatuses[number];
export type Draft = ReturnType<typeof invoiceInput>;

export function invoiceScope(organizationId: string, id: string) {
  return and(eq(invoices.organizationId, organizationId), eq(invoices.id, id));
}

export async function findInvoice(tx: Transaction, organizationId: string, id: string, locked = false) {
  const query = tx.select().from(invoices).where(invoiceScope(organizationId, id));
  const [invoice] = locked ? await query.for("update") : await query;
  if (!invoice) throw new NotFoundException("Invoice not found");
  return invoice;
}

export function serializeInvoice(invoice: Invoice) {
  const { sourceHash: _sourceHash, ...fields } = invoice;
  const tax = taxComponents(invoice.taxPaise, invoice.gstMode);
  return {
    ...fields, totalPaise: String(invoice.totalPaise), balancePaise: String(invoice.balancePaise),
    taxPaise: String(invoice.taxPaise), discountPaise: String(invoice.discountPaise), writeOffPaise: String(invoice.writeOffPaise),
    taxComponents: { igst: String(tax.igst), cgst: String(tax.cgst), local: String(tax.local) },
  };
}

const related = {
  paidPaise: sql<string>`coalesce((select sum(p.amount_paise) from payflow.payment_allocation_ledger p
    where p.organization_id=invoices.organization_id and p.invoice_id=invoices.id and p.reversed_on is null),0)::text`,
  creditPaise: sql<string>`coalesce((select sum(c.amount_paise) from ${invoiceCredits} c
    where c.organization_id=invoices.organization_id and c.invoice_id=invoices.id),0)::text`,
  disputeStatus: sql<ActiveDispute | null>`(select d.status from ${disputes} d
    where d.organization_id=invoices.organization_id and d.invoice_id=invoices.id
      and d.status in (${activeDisputeStatusSql}) limit 1)`,
};

function position(invoice: Invoice, totals: { paidPaise: string; creditPaise: string; disputeStatus: ActiveDispute | null }) {
  const hasActiveDispute = totals.disputeStatus !== null;
  const open = invoice.status === "issued" && invoice.balancePaise > 0n;
  const daysOverdue = open ? Math.max(0, daysBetween(invoice.dueDate, new Date().toISOString().slice(0, 10))) : 0;
  const cash = BigInt(totals.paidPaise);
  const paymentStatus = invoice.status === "draft" || invoice.status === "cancelled" ? "not_applicable"
    : cash >= invoice.totalPaise ? "paid" : cash === 0n ? "unpaid" : "partially_paid";
  return {
    ...serializeInvoice(invoice), ...totals, hasActiveDispute, paymentStatus, daysOverdue, overdue: daysOverdue > 0,
    risk: open ? assessInvoiceRisk(daysOverdue, hasActiveDispute) : null,
  };
}

export const documentMetadata = {
  id: invoiceDocuments.id, name: invoiceDocuments.name, mediaType: invoiceDocuments.mediaType,
  size: invoiceDocuments.size, createdAt: invoiceDocuments.createdAt,
};

export function serializeCredit(note: typeof invoiceCredits.$inferSelect) {
  return { ...note, amountPaise: String(note.amountPaise), taxPaise: String(note.taxPaise) };
}

export function invoiceLines(tx: Transaction, org: string, id: string) {
  return tx.select().from(invoiceItems)
    .where(and(eq(invoiceItems.organizationId, org), eq(invoiceItems.invoiceId, id))).orderBy(asc(invoiceItems.position));
}

export async function invoiceDetail(tx: Transaction, invoice: Invoice) {
  const [totals] = await tx.select(related).from(invoices).where(invoiceScope(invoice.organizationId, invoice.id));
  const items = await invoiceLines(tx, invoice.organizationId, invoice.id);
  const documents = await tx.select(documentMetadata).from(invoiceDocuments)
    .where(and(eq(invoiceDocuments.organizationId, invoice.organizationId), eq(invoiceDocuments.invoiceId, invoice.id)))
    .orderBy(asc(invoiceDocuments.createdAt), asc(invoiceDocuments.id));
  const credits = await tx.select().from(invoiceCredits)
    .where(and(eq(invoiceCredits.organizationId, invoice.organizationId), eq(invoiceCredits.invoiceId, invoice.id)))
    .orderBy(asc(invoiceCredits.createdAt), asc(invoiceCredits.id));
  return { ...position(invoice, totals), documents, credits: credits.map(serializeCredit), items: items.map((item) => ({
    ...item, unitPricePaise: String(item.unitPricePaise), totalPaise: String(item.totalPaise),
    discountPaise: String(item.discountPaise), taxPaise: String(item.taxPaise),
  })) };
}

export async function activeInvoiceCustomer(tx: Transaction, org: string, id: string) {
  const [customer] = await tx.select().from(customers).where(and(eq(customers.organizationId, org), eq(customers.id, id))).for("share");
  if (!customer) throw new NotFoundException("Customer not found");
  if (customer.archivedAt) throw new ConflictException("Choose an active customer for this invoice");
  return customer;
}

async function billingParties(tx: Transaction, org: string, customer: typeof customers.$inferSelect) {
  const [organization] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, org));
  return { seller: organization.name, buyer: customer.companyName ?? customer.name,
    buyerGstin: customer.gstin, buyerAddress: customer.billingAddress };
}

export async function lockInvoiceNumbers(tx: Transaction, org: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-numbers:${org}`},0))`);
}

export async function nextNumber(tx: Transaction, org: string, kind: "invoice" | "credit") {
  const [sequence] = await tx.insert(invoiceNumberSequences).values({ organizationId: org, kind, lastNumber: 1 })
    .onConflictDoUpdate({ target: [invoiceNumberSequences.organizationId, invoiceNumberSequences.kind],
      set: { lastNumber: sql`${invoiceNumberSequences.lastNumber}+1` } }).returning();
  return `${kind === "invoice" ? "PF" : "CN"}-${String(sequence.lastNumber).padStart(6, "0")}`;
}

async function numberExists(tx: Transaction, org: string, number: string, id?: string) {
  const [existing] = await tx.select({ id: invoices.id }).from(invoices).where(and(
    eq(invoices.organizationId, org), sql`lower(${invoices.number})=lower(${number})`,
    id ? sql`${invoices.id} <> ${id}` : undefined)).limit(1);
  return Boolean(existing);
}

export async function saveDraft(tx: Transaction, org: string, actor: string, draft: Draft,
  options: { id?: string; sourceHash?: string; effectiveOn?: string } = {}) {
  const prior = options.id ? await findInvoice(tx, org, options.id, true) : null;
  if (prior && prior.status !== "draft") throw new ConflictException("Only draft invoices can be edited");
  const customer = await activeInvoiceCustomer(tx, org, draft.customerId);
  const { items, number: requested, dueDate, paymentTermsDays, ...amounts } = draft;
  let number = requested ?? prior?.number;
  if (number && number !== prior?.number && await numberExists(tx, org, number, prior?.id)) {
    throw new ConflictException("Invoice number already exists");
  }
  if (!number) do { number = await nextNumber(tx, org, "invoice"); } while (await numberExists(tx, org, number));
  const [organizationSettings] = await tx.select({preferences:organizationPreferences.preferences}).from(organizationPreferences)
    .where(eq(organizationPreferences.organizationId,org));
  const terms = paymentTermsDays ?? customer.paymentTermsDays ?? organizationSettings?.preferences.defaultPaymentTermsDays ?? null;
  const effectiveOn = options.effectiveOn ?? new Date().toISOString().slice(0, 10);
  if (!dueDate && terms === null) throw new ConflictException("Enter a due date or payment terms");
  const values = { ...amounts, number, dueDate: dueDate ?? datePlusDays(effectiveOn, terms ?? 0), paymentTermsDays: terms,
    balancePaise: amounts.totalPaise, ...(options.sourceHash ? { sourceHash: options.sourceHash } : {}) };
  const [invoice] = prior
    ? await tx.update(invoices).set({ ...values, updatedAt: sql`now()` }).where(invoiceScope(org, prior.id)).returning()
    : await tx.insert(invoices).values({ ...values, organizationId: org }).returning();
  if (prior) await tx.delete(invoiceItems).where(and(eq(invoiceItems.organizationId, org), eq(invoiceItems.invoiceId, invoice.id)));
  await tx.insert(invoiceItems).values(items.map((item) => ({ ...item, organizationId: org, invoiceId: invoice.id })));
  await recordEvent(tx, { organizationId: org, actorId: actor, action: prior ? "invoice.updated" : "invoice.created",
    resourceId: invoice.id, metadata: { totalPaise: String(invoice.totalPaise) } });
  return invoice;
}

export function draftConflict(error: unknown): never {
  const cause = (error as { cause?: { constraint?: string } }).cause;
  if (cause?.constraint === "invoice_organization_number_unique") throw new ConflictException("Invoice number already exists");
  if (cause?.constraint === "invoice_org_source_unique") throw new ConflictException("This invoice source has already been saved");
  throw error;
}

export class InvoicesService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, orgId: string, limit: number, after?: string, directory?: ReturnType<typeof invoiceDirectory>) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const { q, status, sort } = directory ?? {};
      const field = sort === "due" ? invoices.dueDate : sort === "balance" ? invoices.balancePaise : invoices.createdAt;
      const ordering = sort === "due" ? asc : desc;
      const anchor = tx.select({ field, id: invoices.id }).from(invoices).where(after ? invoiceScope(orgId, after) : undefined);
      const cursor = after && (sort ? sort === "due" ? sql`(${field},${invoices.id}) > (${anchor})`
        : sql`(${field},${invoices.id}) < (${anchor})` : gt(invoices.id, after));
      const statusFilters = {
        draft: eq(invoices.status, "draft"), issued: eq(invoices.status, "issued"),
        cancelled: eq(invoices.status, "cancelled"), written_off: eq(invoices.status, "written_off"),
        overdue: and(eq(invoices.status, "issued"), gt(invoices.balancePaise, 0n),
          sql`${invoices.dueDate} < ${new Date().toISOString().slice(0, 10)}`),
        disputed: sql`${related.disputeStatus} is not null`,
        paid: sql`${related.paidPaise}::bigint = ${invoices.totalPaise}`,
        partially_paid: sql`${related.paidPaise}::bigint between 1 and ${invoices.totalPaise} - 1`,
      };
      const rows = await tx.select({ invoice: invoices, customerName: customers.name, ...related }).from(invoices)
        .innerJoin(customers, and(eq(customers.organizationId, invoices.organizationId), eq(customers.id, invoices.customerId)))
        .where(and(eq(invoices.organizationId, orgId), cursor || undefined, status ? statusFilters[status] : undefined, q ?
          sql`(strpos(lower(${invoices.number}), lower(${q})) > 0 or strpos(lower(${customers.name}), lower(${q})) > 0
            or strpos(lower(coalesce(${customers.companyName},'')), lower(${q})) > 0)` : undefined))
        .orderBy(...(sort ? [ordering(field), ordering(invoices.id)] : [asc(invoices.id)])).limit(limit + 1);
      return page(rows.map(({ invoice, customerName, ...totals }) => ({ ...position(invoice, totals), customerName })), limit);
    });
  }

  get(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const [invoice] = await tx.select().from(invoices).where(invoiceScope(orgId, id)).for("share");
      if (!invoice) throw new NotFoundException("Invoice not found");
      return invoiceDetail(tx, invoice);
    });
  }

  async save(headers: Headers, orgId: string, draft: Draft, id?: string) {
    try {
      return await this.access.within(headers, orgId, "write", async (tx, actorId) => {
        await lockInvoiceNumbers(tx, orgId);
        return invoiceDetail(tx, await saveDraft(tx, orgId, actorId, draft, { id }));
      });
    } catch (error) { return draftConflict(error); }
  }

  issue(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, orgId, id, true);
      if (invoice.status === "issued") return serializeInvoice(invoice);
      if (invoice.status !== "draft") throw new ConflictException("A closed invoice cannot be issued");
      const customer = await activeInvoiceCustomer(tx, orgId, invoice.customerId);
      const parties = await billingParties(tx, orgId, customer);
      const [issued] = await tx.update(invoices).set({ status: "issued", issuedAt: sql`now()`, updatedAt: sql`now()`, parties })
        .where(invoiceScope(orgId, id)).returning();
      await recordEvent(tx, { organizationId: orgId, actorId, action: "invoice.issued", resourceId: id, metadata: {} });
      return serializeInvoice(issued);
    });
  }

  async import(headers: Headers, org: string, batch: { draft: Draft; sourceHash: string }[]) {
    try {
      return await this.access.within(headers, org, "write", async (tx, actor) => {
        await lockInvoiceNumbers(tx, org);
        const ids: string[] = [];
        for (const { draft, sourceHash } of batch) ids.push((await saveDraft(tx, org, actor, draft, { sourceHash })).id);
        return { ids, imported: ids.length };
      });
    } catch (error) { return draftConflict(error); }
  }

  pdfData(headers: Headers, org: string, id: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const invoice = await findInvoice(tx, org, id);
      const [customer] = await tx.select().from(customers).where(and(eq(customers.organizationId, org), eq(customers.id, invoice.customerId)));
      const parties = invoice.parties ?? await billingParties(tx, org, customer);
      return { ...await invoiceDetail(tx, invoice), parties };
    }, { isolationLevel: "repeatable read" });
  }
}
