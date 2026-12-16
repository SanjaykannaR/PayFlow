import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { activeDisputeStatusSql, and, eq, sql } from "@payflow/db/queries";
import { disputes, invoiceCredits, invoiceDocuments, invoices, member } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { allows } from "@payflow/db/permissions";
import { recordEvent } from "../receivables/audit.js";
import { documentMetadata, draftConflict, findInvoice, invoiceDetail, invoiceScope, lockInvoiceNumbers, nextNumber,
  saveDraft, serializeCredit, serializeInvoice, type Draft } from "./invoices.service.js";

type Headers = IncomingMessage["headers"];
export const maxDocumentBytes = 2 * 1024 * 1024;
export const documentUploadLimits = { limits: { fileSize: maxDocumentBytes, files: 1, fields: 3, fieldSize: 100_000 } };

export function invoiceFile(file: { originalname: string; buffer: Buffer } | undefined) {
  if (!file?.buffer.length || file.buffer.length > maxDocumentBytes) throw new BadRequestException("Choose a file up to 2 MB");
  const bytes = file.buffer;
  let mediaType: "application/pdf" | "image/png" | "image/jpeg";
  if (bytes.subarray(0, 5).toString() === "%PDF-") mediaType = "application/pdf";
  else if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") mediaType = "image/png";
  else if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") mediaType = "image/jpeg";
  else throw new BadRequestException("Upload a PDF, PNG, or JPEG file");
  const extension = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" }[mediaType];
  const stem = file.originalname.split(/[\\/]/).at(-1)?.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 145);
  return { mediaType, name: `${stem || "invoice-file"}.${extension}`, content: bytes,
    size: bytes.length, sourceHash: createHash("sha256").update(bytes).digest("hex") };
}

export async function attachInvoiceFile(tx: Transaction, org: string, invoice: string, actorId: string, file: ReturnType<typeof invoiceFile>) {
  // Callers hold the invoice lock or have just inserted the draft.
  const scope = and(eq(invoiceDocuments.organizationId, org), eq(invoiceDocuments.invoiceId, invoice));
  const [previous] = await tx.select(documentMetadata).from(invoiceDocuments)
    .where(and(scope, eq(invoiceDocuments.sourceHash, file.sourceHash)));
  if (previous) return previous;
  const [limit] = await tx.select({ count: sql<number>`count(*)::int` }).from(invoiceDocuments).where(scope);
  if (limit.count >= 10) throw new ConflictException("An invoice can hold up to ten documents");
  const [document] = await tx.insert(invoiceDocuments).values({ ...file, organizationId: org, invoiceId: invoice })
    .returning(documentMetadata);
  await recordEvent(tx, { organizationId: org, actorId, resourceId: invoice, action: "invoice.document_added",
    metadata: { documentId: document.id } });
  return document;
}

async function requireNoActiveDispute(tx: Transaction, org: string, invoice: string) {
  const [active] = await tx.select({ id: disputes.id }).from(disputes).where(and(eq(disputes.organizationId, org),
    eq(disputes.invoiceId, invoice), sql`${disputes.status} in (${activeDisputeStatusSql})`)).limit(1);
  if (active) throw new ConflictException("Resolve the active dispute before adjusting this invoice");
}

export class InvoiceRecords {
  constructor(private readonly access: TenantAccess) {}

  close(headers: Headers, org: string, id: string, status: "cancelled" | "written_off", reason: string) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, org, id, true);
      if (invoice.status === status && invoice.closureReason === reason) return serializeInvoice(invoice);
      if (invoice.status !== "issued" && invoice.status !== "draft") throw new ConflictException("Invoice is already closed");
      if (status === "cancelled" && invoice.status === "issued" && invoice.totalPaise !== invoice.balancePaise) {
        throw new ConflictException("An issued invoice with payments or credits cannot be cancelled");
      }
      if (status === "written_off" && (invoice.status !== "issued" || invoice.balancePaise === 0n)) {
        throw new ConflictException("Only an issued invoice with an open balance can be written off");
      }
      await requireNoActiveDispute(tx, org, id);
      const writeOffPaise = status === "written_off" ? invoice.writeOffPaise + invoice.balancePaise : invoice.writeOffPaise;
      const [closed] = await tx.update(invoices).set({
        status, writeOffPaise, balancePaise: 0n, closedAt: sql`now()`, closureReason: reason, updatedAt: sql`now()`,
        ...(status === "written_off" ? { paymentSettledAt: sql`clock_timestamp()` } : {}),
      }).where(invoiceScope(org, id)).returning();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: `invoice.${status}`,
        metadata: { amountPaise: String(invoice.balancePaise) } });
      return serializeInvoice(closed);
    });
  }

  credit(headers: Headers, org: string, id: string, key: string, data: { amountPaise: bigint; taxPaise: bigint; reason: string }) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`invoice-credit:${org}:${key}`},0))`);
      const [previous] = await tx.select().from(invoiceCredits).where(and(eq(invoiceCredits.organizationId, org), eq(invoiceCredits.idempotencyKey, key)));
      if (previous) {
        if (previous.invoiceId !== id || previous.amountPaise !== data.amountPaise
          || previous.taxPaise !== data.taxPaise || previous.reason !== data.reason) {
          throw new ConflictException("Idempotency key already used for a different credit note");
        }
        return serializeCredit(previous);
      }
      const invoice = await findInvoice(tx, org, id, true);
      if (invoice.status !== "issued" || data.amountPaise > invoice.balancePaise) {
        throw new ConflictException("Credit must be within the issued invoice's outstanding balance");
      }
      await requireNoActiveDispute(tx, org, id);
      const [used] = await tx.select({ amount: sql<string>`coalesce(sum(${invoiceCredits.amountPaise}),0)::text`,
        tax: sql<string>`coalesce(sum(${invoiceCredits.taxPaise}),0)::text` }).from(invoiceCredits)
        .where(and(eq(invoiceCredits.organizationId, org), eq(invoiceCredits.invoiceId, id)));
      const tax = BigInt(used.tax) + data.taxPaise;
      const base = BigInt(used.amount) + data.amountPaise - tax;
      if (data.taxPaise > data.amountPaise || tax > invoice.taxPaise || base > invoice.totalPaise - invoice.taxPaise) {
        throw new ConflictException("Credit note exceeds the remaining tax or taxable amount");
      }
      const [note] = await tx.insert(invoiceCredits).values({ ...data, organizationId: org, invoiceId: id,
        idempotencyKey: key, number: await nextNumber(tx, org, "credit") }).returning();
      const balancePaise = invoice.balancePaise - data.amountPaise;
      await tx.update(invoices).set({ balancePaise, updatedAt: sql`now()`,
        ...(balancePaise === 0n ? { paymentSettledAt: sql`clock_timestamp()` } : {}),
      })
        .where(invoiceScope(org, id));
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "invoice.credit_added", metadata: {
        creditId: note.id, amountPaise: String(note.amountPaise),
      } });
      return serializeCredit(note);
    });
  }

  attach(headers: Headers, org: string, id: string, file: ReturnType<typeof invoiceFile>) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await findInvoice(tx, org, id, true);
      return attachInvoiceFile(tx, org, id, actorId, file);
    });
  }

  async createWithFile(headers: Headers, org: string, draft: Draft, file: ReturnType<typeof invoiceFile>) {
    try {
      return await this.access.within(headers, org, "write", async (tx, actorId) => {
        await lockInvoiceNumbers(tx, org);
        const invoice = await saveDraft(tx, org, actorId, draft);
        await attachInvoiceFile(tx, org, invoice.id, actorId, file);
        return invoiceDetail(tx, invoice);
      });
    } catch (error) { return draftConflict(error); }
  }

  download(headers: Headers, org: string, id: string, document: string) {
    return this.access.within(headers, org, "read", async (tx) => {
      const [row] = await tx.select().from(invoiceDocuments).where(and(eq(invoiceDocuments.organizationId, org),
        eq(invoiceDocuments.invoiceId, id), eq(invoiceDocuments.id, document)));
      if (!row) throw new NotFoundException("Invoice document not found");
      return row;
    });
  }

  activity(headers: Headers, org: string, id: string, limit: number, after?: string) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      await findInvoice(tx, org, id);
      const [membership] = await tx.select({ role: member.role }).from(member)
        .where(and(eq(member.organizationId, org), eq(member.userId, actor)));
      const manager = allows(membership.role, "agents");
      const result = await tx.execute<{ id: string; action: string; createdAt: Date; actor: string | null }>(sql`
        with runs as (select id from payflow.collection_runs where organization_id=${org} and invoice_id=${id}),
        drafts as (select id from payflow.reminder_drafts where organization_id=${org} and run_id in (select id from runs)),
        approvals as (select id from payflow.reminder_approvals where organization_id=${org} and draft_id in (select id from drafts))
        select a.id,a.action,a.created_at as "createdAt",u.name as actor
        from payflow.audit_events a left join payflow."user" u on u.id=a.actor_id
        where a.organization_id=${org} and (
          (a.resource_id=${id} and a.action like 'invoice.%') or
          (a.action like 'payment.%' and a.resource_id in
            (select payment_id from payflow.payment_allocations where organization_id=${org} and invoice_id=${id})) or
          (a.action like 'dispute.%' and a.resource_id in
            (select id from payflow.disputes where organization_id=${org} and invoice_id=${id})) or
          (${manager} and a.action like 'collections.%' and a.resource_id in
            (select id from runs union all select id from drafts union all select id from payflow.reminder_deliveries
              where organization_id=${org} and approval_id in(select id from approvals)))
        ) and (${after ?? null}::uuid is null or (a.created_at,a.id) <
          (select c.created_at,c.id from payflow.audit_events c where c.organization_id=${org} and c.id=${after ?? null}::uuid))
        order by a.created_at desc,a.id desc limit ${limit + 1}`);
      const items = result.rows.slice(0, limit);
      return { items, nextCursor: result.rows.length > limit ? items.at(-1)?.id ?? null : null };
    });
  }
}
