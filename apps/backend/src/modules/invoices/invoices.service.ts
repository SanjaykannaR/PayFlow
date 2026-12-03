import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { and, asc, eq, exists, gt, sql } from "@payflow/db/queries";
import { customers, disputes, invoiceItems, invoices } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import type { invoiceInput } from "./invoice-input.js";

type Headers = IncomingMessage["headers"];
type Invoice = typeof invoices.$inferSelect;
type Draft = ReturnType<typeof invoiceInput>;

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
  return { ...invoice, totalPaise: String(invoice.totalPaise), balancePaise: String(invoice.balancePaise) };
}

async function detail(tx: Transaction, invoice: Invoice) {
  const items = await tx.select().from(invoiceItems)
    .where(and(eq(invoiceItems.organizationId, invoice.organizationId), eq(invoiceItems.invoiceId, invoice.id)))
    .orderBy(asc(invoiceItems.position));
  return { ...serializeInvoice(invoice), items: items.map(({ position, description, quantity, unitPricePaise, totalPaise }) =>
    ({ position, description, quantity, unitPricePaise: String(unitPricePaise), totalPaise: String(totalPaise) })) };
}

export class InvoicesService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, orgId: string, limit: number, after?: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const openDisputes = tx.select({ id: disputes.id }).from(disputes).where(and(
        eq(disputes.organizationId, invoices.organizationId), eq(disputes.invoiceId, invoices.id),
        sql`${disputes.status} in ('open', 'in_review')`,
      ));
      const rows = await tx.select({ invoice: invoices, customerName: customers.name,
        hasActiveDispute: exists(openDisputes).mapWith(Boolean) }).from(invoices)
        .innerJoin(customers, and(eq(customers.organizationId, invoices.organizationId), eq(customers.id, invoices.customerId)))
        .where(and(eq(invoices.organizationId, orgId), after ? gt(invoices.id, after) : undefined))
        .orderBy(asc(invoices.id)).limit(limit + 1);
      return page(rows.map(({ invoice, ...summary }) => ({ ...serializeInvoice(invoice), ...summary })), limit);
    });
  }

  get(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const [invoice] = await tx.select().from(invoices).where(invoiceScope(orgId, id)).for("share");
      if (!invoice) throw new NotFoundException("Invoice not found");
      return detail(tx, invoice);
    });
  }

  async save(headers: Headers, orgId: string, draft: Draft, id?: string) {
    try {
      return await this.access.within(headers, orgId, "write", async (tx, actorId) => {
        if (id && (await findInvoice(tx, orgId, id, true)).status !== "draft") {
          throw new ConflictException("Issued invoices cannot be edited");
        }
        const [customer] = await tx.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.organizationId, orgId), eq(customers.id, draft.customerId)));
        if (!customer) throw new NotFoundException("Customer not found");
        const { items, ...fields } = draft;
        const values = { ...fields, balancePaise: fields.totalPaise };
        const [invoice] = id
          ? await tx.update(invoices).set({ ...values, updatedAt: sql`now()` }).where(invoiceScope(orgId, id)).returning()
          : await tx.insert(invoices).values({ ...values, organizationId: orgId }).returning();
        if (id) {
          await tx.delete(invoiceItems).where(and(eq(invoiceItems.organizationId, orgId), eq(invoiceItems.invoiceId, id)));
        }
        await tx.insert(invoiceItems).values(items.map((item) => ({ ...item, organizationId: orgId, invoiceId: invoice.id })));
        await recordEvent(tx, { organizationId: orgId, actorId, action: id ? "invoice.updated" : "invoice.created",
          resourceId: invoice.id, metadata: { totalPaise: String(invoice.totalPaise) } });
        return detail(tx, invoice);
      });
    } catch (error) {
      const cause = (error as { cause?: { constraint?: string } }).cause;
      if (cause?.constraint === "invoice_organization_number_unique") {
        throw new ConflictException("Invoice number already exists");
      }
      throw error;
    }
  }

  issue(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, orgId, id, true);
      if (invoice.status === "issued") return serializeInvoice(invoice);
      const [issued] = await tx.update(invoices).set({ status: "issued", issuedAt: sql`now()`, updatedAt: sql`now()` })
        .where(invoiceScope(orgId, id)).returning();
      await recordEvent(tx, { organizationId: orgId, actorId, action: "invoice.issued", resourceId: id, metadata: {} });
      return serializeInvoice(issued);
    });
  }
}
