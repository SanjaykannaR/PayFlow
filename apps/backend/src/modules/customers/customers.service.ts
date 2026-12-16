import type { IncomingMessage } from "node:http";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { collectionRuns, customerContacts, customerNotes, customers, invoices, member, paymentPromises, reminderApprovals, reminderDrafts } from "@payflow/db/schema";
import { and, asc, eq, gt, sql } from "@payflow/db/queries";
import { requireMembership, TenantAccess, type Transaction } from "../identity/tenant-access.js";
import { allows } from "@payflow/db/permissions";
import { recordEvent } from "../receivables/audit.js";
import type { CustomerInput, NewCustomer, directoryInput, parseContact, profileInput } from "./customer-input.js";
import { customerDirectory, directoryCsv } from "./customer-directory.js";
import { profileContent, profilePageSize } from "./customer-profile.js";

type Headers = IncomingMessage["headers"];
type Customer = typeof customers.$inferSelect;
const scope = (org: string, id: string) => and(eq(customers.organizationId, org), eq(customers.id, id));

function serialize(customer: Customer) {
  return { ...customer, creditLimitPaise: customer.creditLimitPaise?.toString() ?? null,
    status: customer.archivedAt ? "archived" : "active" };
}

async function findCustomer(tx: Transaction, org: string, id: string, lock = false) {
  const select = tx.select().from(customers).where(scope(org, id));
  const [customer] = await (lock ? select.for("update") : select);
  if (!customer) throw new NotFoundException("Customer not found");
  return customer;
}

async function lockDirectoryWrites(tx: Transaction, org: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customer-directory:${org}`},0))`);
}

async function checkDuplicate(tx: Transaction, org: string, data: NewCustomer, priorId?: string) {
  if (!data.gstin && !data.email) return;
  const normalized = data.name.trim().replace(/\s+/g, " ");
  const [duplicate] = await tx.select({ id: customers.id }).from(customers)
    .where(and(eq(customers.organizationId, org), priorId ? sql`${customers.id} <> ${priorId}` : undefined,
      sql`((${data.gstin ?? null}::text is not null and ${customers.gstin} = ${data.gstin ?? null}) or
        (lower(${customers.email})=lower(${data.email ?? null}) and
          regexp_replace(lower(btrim(${customers.name})), '[[:space:]]+', ' ', 'g')=lower(${normalized})))`)).limit(1);
  if (duplicate) throw new ConflictException("A customer with this GSTIN or name and billing email already exists.");
}

async function insertCustomer(tx: Transaction, org: string, actorId: string, data: NewCustomer) {
  await checkDuplicate(tx, org, data);
  const [customer] = await tx.insert(customers).values({ ...data, organizationId: org }).returning();
  await recordEvent(tx, { organizationId: org, actorId, resourceId: customer.id, action: "customer.created", metadata: {} });
  return serialize(customer);
}

export async function invalidateApprovals(tx: Transaction, org: string, id: string, actorId: string, reason: string) {
  const invalidated = await tx.update(reminderApprovals).set({ invalidatedAt: sql`now()` }).where(and(
    eq(reminderApprovals.organizationId, org), sql`${reminderApprovals.invalidatedAt} is null`,
    sql`exists (select 1 from ${reminderDrafts}
      join ${collectionRuns} on ${collectionRuns.organizationId} = ${reminderDrafts.organizationId}
        and ${collectionRuns.id} = ${reminderDrafts.runId}
      join ${invoices} on ${invoices.organizationId} = ${collectionRuns.organizationId}
        and ${invoices.id} = ${collectionRuns.invoiceId}
      where ${reminderDrafts.organizationId} = ${reminderApprovals.organizationId}
        and ${reminderDrafts.id} = ${reminderApprovals.draftId} and ${invoices.customerId} = ${id})`,
  )).returning({ approvalId: reminderApprovals.id, draftId: reminderApprovals.draftId });
  for (const { approvalId, draftId } of invalidated) {
    await recordEvent(tx, { organizationId: org, actorId, resourceId: draftId,
      action: "collections.approval_invalidated", metadata: { approvalId, reason } });
  }
}

export class CustomersService {
  constructor(private readonly access: TenantAccess) {}

  list(headers: IncomingMessage["headers"], orgId: string, limit: number, after?: string) {
    return this.access.within(headers, orgId, "read", async (transaction) => {
      const rows = await transaction.select().from(customers)
        .where(and(eq(customers.organizationId, orgId), after ? gt(customers.id, after) : undefined))
        .orderBy(asc(customers.id)).limit(limit + 1);
      const items = rows.slice(0, limit).map(serialize);
      return { items, nextCursor: rows.length > limit ? items.at(-1)!.id : null };
    });
  }

  get(headers: IncomingMessage["headers"], orgId: string, id: string) {
    return this.access.within(headers, orgId, "read", async (transaction) => serialize(await findCustomer(transaction, orgId, id)));
  }

  create(headers: IncomingMessage["headers"], orgId: string, data: CustomerInput & { name: string }) {
    return this.access.within(headers, orgId, "write", async (transaction, actorId) => {
      await lockDirectoryWrites(transaction, orgId);
      return insertCustomer(transaction, orgId, actorId, data);
    });
  }

  update(headers: IncomingMessage["headers"], orgId: string, id: string, data: CustomerInput) {
    return this.access.within(headers, orgId, "write", async (transaction, actorId) => {
      await lockDirectoryWrites(transaction, orgId);
      const prior = await findCustomer(transaction, orgId, id, true);
      if (["name", "email", "gstin"].some((key) => key in data)) {
        await checkDuplicate(transaction, orgId, { ...prior, ...data }, id);
      }
      const [customer] = await transaction.update(customers).set({ ...data, updatedAt: sql`now()` })
        .where(scope(orgId, id)).returning();
      if (customer.email !== prior.email) await invalidateApprovals(transaction, orgId, id, actorId, "billing_email_changed");
      else if (customer.collectionPreference === "paused" && prior.collectionPreference !== "paused") {
        await invalidateApprovals(transaction, orgId, id, actorId, "collections_paused");
      }
      await recordEvent(transaction, { organizationId: orgId, actorId, resourceId: id, action: "customer.updated", metadata: {} });
      return serialize(customer);
    });
  }

  directory(headers: Headers, org: string, filters: ReturnType<typeof directoryInput>) {
    return this.access.within(headers, org, "read", (tx) => customerDirectory(tx, org, filters));
  }

  export(headers: Headers, org: string, filters: ReturnType<typeof directoryInput>) {
    return this.access.within(headers, org, "read", async (tx) => directoryCsv((await customerDirectory(tx, org, filters, true)).items));
  }

  import(headers: Headers, org: string, records: { rowNumber: number; data: NewCustomer }[]) {
    return this.access.within(headers, org, "write", async (tx, actor) => {
      await lockDirectoryWrites(tx, org);
      for (const { rowNumber, data } of records) {
        try {
          await insertCustomer(tx, org, actor, data);
        } catch (error) {
          if (error instanceof ConflictException) throw new ConflictException(`CSV record ${rowNumber}: ${error.message}`);
          throw error;
        }
      }
      return { imported: records.length };
    });
  }

  lifecycle(headers: Headers, org: string, id: string, archive: boolean) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const prior = await findCustomer(tx, org, id, true);
      if (Boolean(prior.archivedAt) === archive) return serialize(prior);
      const [customer] = await tx.update(customers).set({ archivedAt: archive ? sql`now()` : null, updatedAt: sql`now()` })
        .where(scope(org, id)).returning();
      if (archive) await invalidateApprovals(tx, org, id, actorId, "customer_archived");
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id,
        action: archive ? "customer.archived" : "customer.restored", metadata: {} });
      return serialize(customer);
    });
  }

  profile(headers: Headers, org: string, id: string, filter: ReturnType<typeof profileInput>) {
    return this.access.within(headers, org, "read", async (tx, actor) => {
      if (filter.tab === "communications") await requireMembership(tx, org, actor, "write", false, "agents");
      const customer = await findCustomer(tx, org, id);
      const [membership] = await tx.select({ role: member.role }).from(member)
        .where(and(eq(member.organizationId, org), eq(member.userId, actor)));
      const manager = allows(membership.role, "agents");
      const details = await profileContent(tx, org, id, filter.tab, filter.page, manager, customer.creditLimitPaise);
      return { customer: serialize(customer), pageSize: profilePageSize, ...filter, ...details };
    }, { isolationLevel: "repeatable read" });
  }

  contact(headers: Headers, org: string, id: string, data: ReturnType<typeof parseContact> | null, contactId?: string) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await findCustomer(tx, org, id, true);
      const match = contactId ? and(eq(customerContacts.organizationId, org), eq(customerContacts.customerId, id),
        eq(customerContacts.id, contactId)) : undefined;
      const [contact] = match
        ? data ? await tx.update(customerContacts).set(data).where(match).returning() : await tx.delete(customerContacts).where(match).returning()
        : await tx.insert(customerContacts).values({ ...data!, organizationId: org, customerId: id }).returning();
      if (!contact) throw new NotFoundException("Contact not found");
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "customer.contact_changed",
        metadata: { contactId: contact.id, operation: data ? (contactId ? "update" : "create") : "remove" } });
      return contact;
    });
  }

  note(headers: Headers, org: string, id: string, body: string) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await findCustomer(tx, org, id);
      const [note] = await tx.insert(customerNotes).values({ organizationId: org, customerId: id, actorId, body }).returning();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "customer.note_added", metadata: {} });
      return { id: note.id, createdAt: note.createdAt };
    });
  }

  promise(headers: Headers, org: string, id: string, data: { dueDate: string; amountPaise: bigint; note: string | null }) {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      await findCustomer(tx, org, id);
      const [promise] = await tx.insert(paymentPromises).values({ organizationId: org, customerId: id, ...data }).returning();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "customer.promise_recorded", metadata: { promiseId: promise.id } });
      return { ...promise, amountPaise: String(promise.amountPaise) };
    });
  }

  resolvePromise(headers: Headers, org: string, id: string, promiseId: string, status: "kept" | "cancelled") {
    return this.access.within(headers, org, "write", async (tx, actorId) => {
      const match = and(eq(paymentPromises.organizationId, org), eq(paymentPromises.customerId, id), eq(paymentPromises.id, promiseId));
      const [existing] = await tx.select().from(paymentPromises).where(match).for("update");
      if (!existing) throw new NotFoundException("Payment promise not found");
      if (existing.status === status) return { ...existing, amountPaise: String(existing.amountPaise) };
      if (existing.status !== "open") throw new ConflictException("This payment promise already has an outcome");
      const [updated] = await tx.update(paymentPromises).set({ status, resolvedOn: new Date().toISOString().slice(0, 10) })
        .where(match).returning();
      await recordEvent(tx, { organizationId: org, actorId, resourceId: id, action: "customer.promise_resolved", metadata: { promiseId, status } });
      return { ...updated, amountPaise: String(updated.amountPaise) };
    });
  }
}
