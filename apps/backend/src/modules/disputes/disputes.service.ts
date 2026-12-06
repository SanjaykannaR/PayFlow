import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { and, asc, eq, gt, sql } from "@payflow/db/queries";
import { disputeHistory, disputes } from "@payflow/db/schema";
import { TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { findInvoice } from "../invoices/invoices.service.js";
import { recordEvent } from "../receivables/audit.js";
import { page } from "../receivables/input.js";

type Headers = IncomingMessage["headers"];
type Dispute = typeof disputes.$inferSelect;
type Status = Dispute["status"];

const transitions: Record<Status, readonly Status[]> = {
  open: ["in_review", "rejected"],
  in_review: ["resolved", "rejected"],
  resolved: [],
  rejected: [],
};

export function canTransition(from: Status, to: Status) {
  return transitions[from].includes(to);
}

function scope(orgId: string, id: string) {
  return and(eq(disputes.organizationId, orgId), eq(disputes.id, id));
}

async function detail(tx: Transaction, dispute: Dispute) {
  const history = await tx.select().from(disputeHistory)
    .where(and(eq(disputeHistory.organizationId, dispute.organizationId), eq(disputeHistory.disputeId, dispute.id)))
    .orderBy(asc(disputeHistory.sequence));
  return { ...dispute, history };
}

export class DisputesService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: Headers, orgId: string, limit: number, after?: string, invoiceId?: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const rows = await tx.select().from(disputes).where(and(eq(disputes.organizationId, orgId),
        after ? gt(disputes.id, after) : undefined, invoiceId ? eq(disputes.invoiceId, invoiceId) : undefined))
        .orderBy(asc(disputes.id)).limit(limit + 1);
      return page(rows, limit);
    });
  }

  get(headers: Headers, orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (tx) => {
      const [dispute] = await tx.select().from(disputes).where(scope(orgId, id)).for("share");
      if (!dispute) throw new NotFoundException("Dispute not found");
      return detail(tx, dispute);
    });
  }

  open(headers: Headers, orgId: string, invoiceId: string, reason: string) {
    return this.access.within(headers, orgId, "write", async (tx, actorId) => {
      const invoice = await findInvoice(tx, orgId, invoiceId, true);
      if (invoice.status !== "issued" || invoice.balancePaise === 0n) {
        throw new ConflictException("Only issued invoices with a balance can be disputed");
      }
      const [dispute] = await tx.insert(disputes).values({ organizationId: orgId, invoiceId, reason })
        .onConflictDoNothing().returning();
      if (!dispute) throw new ConflictException("The invoice already has an active dispute");
      await tx.insert(disputeHistory).values({ organizationId: orgId, disputeId: dispute.id,
        actorId, sequence: 1, toStatus: "open" });
      await recordEvent(tx, { organizationId: orgId, actorId, action: "dispute.opened", resourceId: dispute.id,
        metadata: { invoiceId, status: "open" } });
      return detail(tx, dispute);
    });
  }

  transition(headers: Headers, orgId: string, id: string, status: Status, note: string) {
    return this.access.within(headers, orgId, "write", (tx, actorId) => transitionDispute(tx, orgId, actorId, id, status, note));
  }
}

export async function transitionDispute(tx: Transaction, orgId: string, actorId: string, id: string, status: Status, note: string) {
  const [dispute] = await tx.select().from(disputes).where(scope(orgId, id)).for("update");
  if (!dispute) throw new NotFoundException("Dispute not found");
  if (!canTransition(dispute.status, status)) throw new ConflictException("Dispute transition is not allowed");
  const [updated] = await tx.update(disputes).set({ status, updatedAt: sql`now()` }).where(scope(orgId, id)).returning();
  await tx.insert(disputeHistory).values({ organizationId: orgId, disputeId: id, actorId,
    sequence: dispute.status === "open" ? 2 : 3, fromStatus: dispute.status, toStatus: status, note });
  await recordEvent(tx, { organizationId: orgId, actorId, action: "dispute.transitioned", resourceId: id,
    metadata: { invoiceId: dispute.invoiceId, fromStatus: dispute.status, toStatus: status } });
  return detail(tx, updated);
}
