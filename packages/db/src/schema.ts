import { bigint, check, date, foreignKey, index, integer, jsonb, primaryKey, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import { payflow } from "./namespace.js";
import { user } from "./identity.js";

export { payflow } from "./namespace.js";

export const organizations = payflow.table("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  logo: text(),
  metadata: text(),
});

export const member = payflow.table("member", {
  id: text().primaryKey(),
  organizationId: uuid().notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text().notNull().default("member"),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("member_organization_user_unique").on(table.organizationId, table.userId),
  index("member_user_idx").on(table.userId),
]);

export const invitation = payflow.table("invitation", {
  id: text().primaryKey(),
  organizationId: uuid().notNull().references(() => organizations.id, { onDelete: "cascade" }),
  email: text().notNull(),
  role: text(),
  status: text().notNull().default("pending"),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  inviterId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
}, (table) => [
  index("invitation_organization_email_idx").on(table.organizationId, table.email),
]);

export const customers = payflow.table("customers", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  name: varchar({ length: 160 }).notNull(),
  email: varchar({ length: 254 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.organizationId, table.id] })]);

export const invoices = payflow.table("invoices", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  customerId: uuid("customer_id").notNull(),
  number: varchar({ length: 48 }).notNull(),
  status: text({ enum: ["draft", "issued"] }).notNull().default("draft"),
  dueDate: date("due_date").notNull(),
  totalPaise: bigint("total_paise", { mode: "bigint" }).notNull(),
  balancePaise: bigint("balance_paise", { mode: "bigint" }).notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "invoice_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }),
  unique("invoice_organization_number_unique").on(table.organizationId, table.number),
  check("invoice_balance_check", sql`${table.totalPaise} > 0 AND ${table.balancePaise} BETWEEN 0 AND ${table.totalPaise}`),
  check("invoice_status_check", sql`(${table.status} = 'draft' AND ${table.issuedAt} IS NULL) OR
    (${table.status} = 'issued' AND ${table.issuedAt} IS NOT NULL)`),
]);

export const invoiceItems = payflow.table("invoice_items", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  position: integer().notNull(),
  description: varchar({ length: 240 }).notNull(),
  quantity: integer().notNull(),
  unitPricePaise: bigint("unit_price_paise", { mode: "bigint" }).notNull(),
  totalPaise: bigint("total_paise", { mode: "bigint" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId, table.position] }),
  foreignKey({ name: "invoice_item_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  check("invoice_item_amount_check", sql`${table.quantity} BETWEEN 1 AND 100000
    AND ${table.unitPricePaise} > 0 AND ${table.totalPaise} = ${table.quantity} * ${table.unitPricePaise}`),
]);

export const payments = payflow.table("payments", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  receivedOn: date("received_on").notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("payment_organization_idempotency_unique").on(table.organizationId, table.idempotencyKey),
  check("payment_amount_check", sql`${table.amountPaise} > 0`),
]);

export const paymentAllocations = payflow.table("payment_allocations", {
  organizationId: uuid("organization_id").notNull(),
  paymentId: uuid("payment_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.paymentId, table.invoiceId] }),
  foreignKey({ name: "allocation_payment_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  foreignKey({ name: "allocation_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  index("allocation_invoice_idx").on(table.organizationId, table.invoiceId),
  check("allocation_amount_check", sql`${table.amountPaise} > 0`),
]);

export const disputeStatuses = ["open", "in_review", "resolved", "rejected"] as const;

export const disputes = payflow.table("disputes", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  invoiceId: uuid("invoice_id").notNull(),
  reason: varchar({ length: 1000 }).notNull(),
  status: text({ enum: disputeStatuses }).notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "dispute_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  index("dispute_invoice_idx").on(table.organizationId, table.invoiceId, table.id),
  uniqueIndex("dispute_active_invoice_unique").on(table.organizationId, table.invoiceId)
    .where(sql`status IN ('open', 'in_review')`),
  check("dispute_status_check", sql`${table.status} IN ('open', 'in_review', 'resolved', 'rejected')`),
]);

export const disputeHistory = payflow.table("dispute_history", {
  organizationId: uuid("organization_id").notNull(),
  disputeId: uuid("dispute_id").notNull(),
  sequence: integer().notNull(),
  actorId: text("actor_id").notNull(),
  fromStatus: text("from_status", { enum: disputeStatuses }),
  toStatus: text("to_status", { enum: disputeStatuses }).notNull(),
  note: varchar({ length: 1000 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.disputeId, table.sequence] }),
  foreignKey({ name: "dispute_history_tenant_fk", columns: [table.organizationId, table.disputeId],
    foreignColumns: [disputes.organizationId, disputes.id] }),
]);

export const auditEvents = payflow.table("audit_events", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  action: text().notNull(),
  resourceId: uuid("resource_id").notNull(),
  metadata: jsonb().$type<Record<string, string>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  index("audit_org_resource_idx").on(table.organizationId, table.resourceId),
]);

export const collectionRuns = payflow.table("collection_runs", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  invoiceId: uuid("invoice_id").notNull(),
  actorId: text("actor_id").notNull(),
  idempotencyKey: uuid("idempotency_key"),
  capabilityHash: varchar("capability_hash", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("collection_run_org_idempotency_unique").on(table.organizationId, table.idempotencyKey),
  foreignKey({ name: "collection_run_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
]);

export const reminderDrafts = payflow.table("reminder_drafts", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  runId: uuid("run_id").notNull(),
  revision: integer().notNull().default(1),
  recipient: varchar({ length: 254 }).notNull(),
  subject: varchar({ length: 200 }).notNull(),
  body: varchar({ length: 4000 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "reminder_draft_run_tenant_fk", columns: [table.organizationId, table.runId],
    foreignColumns: [collectionRuns.organizationId, collectionRuns.id] }),
  unique("reminder_draft_run_unique").on(table.organizationId, table.runId),
]);

export const reminderDraftHistory = payflow.table("reminder_draft_history", {
  organizationId: uuid("organization_id").notNull(),
  draftId: uuid("draft_id").notNull(),
  revision: integer().notNull(),
  recipient: varchar({ length: 254 }).notNull(),
  subject: varchar({ length: 200 }).notNull(),
  body: varchar({ length: 4000 }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.draftId, table.revision] }),
  foreignKey({ name: "reminder_history_draft_tenant_fk", columns: [table.organizationId, table.draftId],
    foreignColumns: [reminderDrafts.organizationId, reminderDrafts.id] }),
]);

export const reminderApprovals = payflow.table("reminder_approvals", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  draftId: uuid("draft_id").notNull(),
  revision: integer().notNull(),
  recipient: varchar({ length: 254 }).notNull(),
  subject: varchar({ length: 200 }).notNull(),
  body: varchar({ length: 4000 }).notNull(),
  actorId: text("actor_id").notNull(),
  invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("reminder_approval_revision_unique").on(table.organizationId, table.draftId, table.revision),
  foreignKey({ name: "reminder_approval_draft_tenant_fk", columns: [table.organizationId, table.draftId],
    foreignColumns: [reminderDrafts.organizationId, reminderDrafts.id] }),
]);

export const deliveryStatuses = ["queued", "sending", "sent", "failed", "blocked", "uncertain"] as const;

export const reminderDeliveries = payflow.table("reminder_deliveries", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  approvalId: uuid("approval_id").notNull(),
  actorId: text("actor_id").notNull(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  status: text({ enum: deliveryStatuses }).notNull().default("queued"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("reminder_delivery_approval_unique").on(table.organizationId, table.approvalId),
  unique("reminder_delivery_key_unique").on(table.organizationId, table.idempotencyKey),
  index("reminder_delivery_queue_idx").on(table.status, table.updatedAt),
  check("reminder_delivery_status_check", sql`${table.status} in ('queued', 'sending', 'sent', 'failed', 'blocked', 'uncertain')`),
  foreignKey({ name: "reminder_delivery_approval_tenant_fk", columns: [table.organizationId, table.approvalId],
    foreignColumns: [reminderApprovals.organizationId, reminderApprovals.id] }),
]);

export const reminderDeliveryAttempts = payflow.table("reminder_delivery_attempts", {
  organizationId: uuid("organization_id").notNull(),
  deliveryId: uuid("delivery_id").notNull(),
  messageId: text("message_id").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.deliveryId] }),
  foreignKey({ name: "reminder_attempt_delivery_tenant_fk", columns: [table.organizationId, table.deliveryId],
    foreignColumns: [reminderDeliveries.organizationId, reminderDeliveries.id] }),
]);

export * from "./identity.js";
