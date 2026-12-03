import type { IncomingMessage } from "node:http";
import { NotFoundException } from "@nestjs/common";
import { collectionRuns, customers, invoices, reminderApprovals, reminderDrafts } from "@payflow/db/schema";
import { and, asc, eq, gt, sql } from "@payflow/db/queries";
import { TenantAccess } from "../identity/tenant-access.js";
import { recordEvent } from "../receivables/audit.js";
import type { CustomerInput } from "./customer-input.js";

export class CustomersService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: IncomingMessage["headers"], orgId: string, limit: number, after?: string) {
    return this.access.within(headers, orgId, "read", async (transaction) => {
      const rows = await transaction.select().from(customers)
        .where(and(eq(customers.organizationId, orgId), after ? gt(customers.id, after) : undefined))
        .orderBy(asc(customers.id)).limit(limit + 1);
      const items = rows.slice(0, limit);
      return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
    });
  }

  get(headers: IncomingMessage["headers"], orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (transaction) => {
      const [customer] = await transaction.select().from(customers)
        .where(and(eq(customers.organizationId, orgId), eq(customers.id, id)));
      if (!customer) throw new NotFoundException("Customer not found");
      return customer;
    });
  }

  create(headers: IncomingMessage["headers"], orgId: string, data: CustomerInput & { name: string }) {
    return this.access.within(headers, orgId, "write", async (transaction) => {
      const [customer] = await transaction.insert(customers)
        .values({ ...data, organizationId: orgId }).returning();
      return customer;
    });
  }

  update(headers: IncomingMessage["headers"], orgId: string, id: string, data: CustomerInput) {
    return this.access.within(headers, orgId, "write", async (transaction, actorId) => {
      const scope = and(eq(customers.organizationId, orgId), eq(customers.id, id));
      const [prior] = await transaction.select({ email: customers.email }).from(customers).where(scope).for("update");
      if (!prior) throw new NotFoundException("Customer not found");
      const [customer] = await transaction.update(customers).set({ ...data, updatedAt: sql`now()` })
        .where(scope).returning();
      if (customer.email !== prior.email) {
        const invalidated = await transaction.update(reminderApprovals).set({ invalidatedAt: sql`now()` }).where(and(
          eq(reminderApprovals.organizationId, orgId), sql`${reminderApprovals.invalidatedAt} is null`,
          sql`exists (select 1 from ${reminderDrafts}
            join ${collectionRuns} on ${collectionRuns.organizationId} = ${reminderDrafts.organizationId}
              and ${collectionRuns.id} = ${reminderDrafts.runId}
            join ${invoices} on ${invoices.organizationId} = ${collectionRuns.organizationId}
              and ${invoices.id} = ${collectionRuns.invoiceId}
            where ${reminderDrafts.organizationId} = ${reminderApprovals.organizationId}
              and ${reminderDrafts.id} = ${reminderApprovals.draftId} and ${invoices.customerId} = ${id})`,
        )).returning({ approvalId: reminderApprovals.id, draftId: reminderApprovals.draftId });
        for (const { approvalId, draftId } of invalidated) {
          await recordEvent(transaction, { organizationId: orgId, actorId, resourceId: draftId,
            action: "collections.approval_invalidated", metadata: { approvalId, reason: "billing_email_changed" } });
        }
      }
      return customer;
    });
  }
}
