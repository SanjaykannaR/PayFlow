import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { and, asc, eq, exists, gt, sql } from "@payflow/db/queries";
import { invoices, paymentAllocations, payments } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { findInvoice, invoiceScope } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";
import type { paymentInput } from "./payment-input.js";

type Headers = IncomingMessage["headers"];
type Payment = typeof payments.$inferSelect;

function serialize({ id, organizationId, receivedOn, amountPaise, createdAt }: Payment) {
  return { id, organizationId, receivedOn, amountPaise: String(amountPaise), createdAt };
}

async function detail(tx: Transaction, payment: Payment) {
  const rows = await tx.select().from(paymentAllocations)
    .where(and(eq(paymentAllocations.organizationId, payment.organizationId), eq(paymentAllocations.paymentId, payment.id)))
    .orderBy(asc(paymentAllocations.invoiceId));
  return { ...serialize(payment), allocations: rows.map(({ invoiceId, amountPaise }) => ({ invoiceId, amountPaise: String(amountPaise) })) };
}

export class PaymentsService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, orgId: string, limit: number, after?: string, invoiceId?: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const allocation = invoiceId ? exists(tx.select({ id: paymentAllocations.paymentId }).from(paymentAllocations)
        .where(and(eq(paymentAllocations.organizationId, orgId), eq(paymentAllocations.invoiceId, invoiceId),
          eq(paymentAllocations.paymentId, payments.id)))) : undefined;
      const rows = await tx.select({ payment: payments,
        allocatedPaise: invoiceId ? sql<string>`(select ${paymentAllocations.amountPaise}::text from ${paymentAllocations}
          where ${paymentAllocations.organizationId}=${payments.organizationId} and ${paymentAllocations.paymentId}=${payments.id}
            and ${paymentAllocations.invoiceId}=${invoiceId})` : sql<null>`null`,
      }).from(payments)
        .where(and(eq(payments.organizationId, orgId), after ? gt(payments.id, after) : undefined, allocation))
        .orderBy(asc(payments.id)).limit(limit + 1);
      return page(rows.map(({ payment, allocatedPaise }) => ({ ...serialize(payment), ...(allocatedPaise ? { allocatedPaise } : {}) })), limit);
    });
  }

  get(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const [payment] = await tx.select().from(payments).where(and(eq(payments.organizationId, orgId), eq(payments.id, id)));
      if (!payment) throw new NotFoundException("Payment not found");
      return detail(tx, payment);
    });
  }

  record(headers: Headers, orgId: string, input: ReturnType<typeof paymentInput>) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const { allocations, ...fields } = input;
      const [payment] = await tx.insert(payments).values({ ...fields, organizationId: orgId })
        .onConflictDoNothing({ target: [payments.organizationId, payments.idempotencyKey] }).returning();
      if (!payment) {
        const [existing] = await tx.select().from(payments)
          .where(and(eq(payments.organizationId, orgId), eq(payments.idempotencyKey, input.idempotencyKey)));
        if (existing.requestHash !== input.requestHash) throw new ConflictException("Idempotency key payload differs");
        return detail(tx, existing);
      }

      let customerId: string | undefined;
      for (const allocation of allocations) {
        const invoice = await findInvoice(tx, orgId, allocation.invoiceId, true);
        if (invoice.status !== "issued") throw new ConflictException("Payments require issued invoices");
        if (allocation.amountPaise > invoice.balancePaise) throw new ConflictException("Allocation exceeds invoice balance");
        customerId ??= invoice.customerId;
        if (customerId !== invoice.customerId) throw new ConflictException("Invoices must belong to the same customer");
        await tx.update(invoices).set({
          balancePaise: invoice.balancePaise - allocation.amountPaise,
          updatedAt: sql`now()`,
        }).where(invoiceScope(orgId, invoice.id));
      }
      await tx.insert(paymentAllocations).values(allocations.map((entry) => ({
        ...entry, organizationId: orgId, paymentId: payment.id,
      })));
      await recordEvent(tx, { organizationId: orgId, actorId, action: "payment.recorded", resourceId: payment.id,
        metadata: { amountPaise: String(payment.amountPaise), allocationCount: String(allocations.length) } });
      return detail(tx, payment);
    });
  }
}
