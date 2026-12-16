import { bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, numeric, primaryKey, text, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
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

export const organizationPreferences = payflow.table("organization_preferences", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  preferences: jsonb().$type<{ defaultPaymentTermsDays:number; collectionLanguage:"en"|"ta"; aiEnabled:boolean; requireApproval:boolean }>().notNull()
    .default({defaultPaymentTermsDays:30,collectionLanguage:"en",aiEnabled:true,requireApproval:true}),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", {withTimezone:true}).notNull().defaultNow(),
});

export const member = payflow.table("member", {
  id: text().primaryKey(),
  organizationId: uuid().notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId: text().notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text().notNull().default("member"),
  suspended: boolean().notNull().default(false),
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
  companyName: varchar("company_name", { length: 160 }),
  contactPerson: varchar("contact_person", { length: 160 }),
  phone: varchar({ length: 32 }),
  gstin: varchar({ length: 15 }),
  billingAddress: varchar("billing_address", { length: 650 }),
  paymentTermsDays: integer("payment_terms_days"),
  creditLimitPaise: bigint("credit_limit_paise", { mode: "bigint" }),
  collectionPreference: text("collection_preference", { enum: ["email", "paused"] }).notNull().default("email"),
  category: text({ enum: ["standard", "priority", "strategic"] }).notNull().default("standard"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("customer_org_gstin_unique").on(table.organizationId, table.gstin),
  check("customer_credit_limit_check", sql`${table.creditLimitPaise} > 0`),
  check("customer_payment_terms_check", sql`${table.paymentTermsDays} between 0 and 365`),
  check("customer_collection_preference_check", sql`${table.collectionPreference} in ('email','paused')`),
  check("customer_workflow_category_check", sql`${table.category} in ('standard','priority','strategic')`),
]);

export const customerContacts = payflow.table("customer_contacts", {
  organizationId: uuid("organization_id").notNull(),
  customerId: uuid("customer_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  name: varchar({ length: 160 }).notNull(),
  email: varchar({ length: 254 }),
  phone: varchar({ length: 32 }),
  role: varchar({ length: 80 }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.customerId, table.id] }),
  foreignKey({ name: "customer_contact_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }).onDelete("cascade"),
]);

export const customerNotes = payflow.table("customer_notes", {
  organizationId: uuid("organization_id").notNull(),
  customerId: uuid("customer_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  body: varchar({ length: 2000 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.customerId, table.id] }),
  foreignKey({ name: "customer_note_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }).onDelete("cascade"),
]);

export const paymentPromises = payflow.table("payment_promises", {
  organizationId: uuid("organization_id").notNull(),
  customerId: uuid("customer_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  dueDate: date("due_date").notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  note: varchar({ length: 500 }),
  status: text({ enum: ["open", "kept", "cancelled"] }).notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  resolvedOn: date("resolved_on"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.customerId, table.id] }),
  foreignKey({ name: "payment_promise_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }).onDelete("cascade"),
  check("payment_promise_amount_check", sql`${table.amountPaise} > 0`),
  check("payment_promise_status_check", sql`(${table.status} = 'open' and ${table.resolvedOn} is null)
    or (${table.status} in ('kept','cancelled') and ${table.resolvedOn} is not null)`),
]);

export type InvoiceParties = {
  seller: string; buyer: string; buyerGstin: string | null; buyerAddress: string | null;
};

export const invoiceNumberSequences = payflow.table("invoice_number_sequences", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  kind: text({ enum: ["invoice", "credit"] }).notNull(),
  lastNumber: integer("last_number").notNull(),
}, (table) => [primaryKey({ columns: [table.organizationId, table.kind] })]);

export const invoices = payflow.table("invoices", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  customerId: uuid("customer_id").notNull(),
  number: varchar({ length: 48 }).notNull(),
  status: text({ enum: ["draft", "issued", "cancelled", "written_off"] }).notNull().default("draft"),
  dueDate: date("due_date").notNull(),
  totalPaise: bigint("total_paise", { mode: "bigint" }).notNull(),
  balancePaise: bigint("balance_paise", { mode: "bigint" }).notNull(),
  taxPaise: bigint("tax_paise", { mode: "bigint" }).notNull().default(sql`0`),
  discountPaise: bigint("discount_paise", { mode: "bigint" }).notNull().default(sql`0`),
  gstMode: text("gst_mode", { enum: ["none", "intra", "union", "inter"] }).notNull().default("none"),
  notes: varchar({ length: 2000 }),
  paymentTermsDays: integer("payment_terms_days"),
  sellerGstin: varchar("seller_gstin", { length: 15 }),
  sellerAddress: varchar("seller_address", { length: 650 }),
  placeOfSupply: varchar("place_of_supply", { length: 120 }),
  parties: jsonb().$type<InvoiceParties>(),
  sourceHash: varchar("source_hash", { length: 64 }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  paymentSettledAt: timestamp("payment_settled_at", { withTimezone: true }),
  closureReason: varchar("closure_reason", { length: 500 }),
  writeOffPaise: bigint("write_off_paise", { mode: "bigint" }).notNull().default(sql`0`),
  issuedAt: timestamp("issued_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "invoice_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }),
  unique("invoice_organization_number_unique").on(table.organizationId, table.number),
  unique("invoice_org_source_unique").on(table.organizationId, table.sourceHash),
  index("invoice_org_customer_idx").on(table.organizationId, table.customerId),
  index("invoice_report_issue_idx").on(table.organizationId, table.issuedAt, table.id),
  check("invoice_balance_check", sql`${table.totalPaise} > 0 AND ${table.balancePaise} BETWEEN 0 AND ${table.totalPaise}`),
  check("invoice_status_check", sql`(${table.status} = 'draft' and ${table.issuedAt} is null and ${table.closedAt} is null) or
    (${table.status} = 'issued' and ${table.issuedAt} is not null and ${table.closedAt} is null) or
    (${table.status} = 'cancelled' and ${table.closedAt} is not null and ${table.balancePaise} = 0) or
    (${table.status} = 'written_off' and ${table.issuedAt} is not null and ${table.closedAt} is not null and ${table.balancePaise} = 0)`),
  check("invoice_tax_check", sql`${table.taxPaise} between 0 and ${table.totalPaise}
    and ${table.discountPaise} >= 0 and ${table.gstMode} in ('none','intra','union','inter')`),
]);

export const invoiceItems = payflow.table("invoice_items", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  position: integer().notNull(),
  description: varchar({ length: 240 }).notNull(),
  quantity: integer().notNull(),
  unitPricePaise: bigint("unit_price_paise", { mode: "bigint" }).notNull(),
  kind: text({ enum: ["product", "service"] }).notNull().default("product"),
  taxCode: varchar("tax_code", { length: 8 }),
  discountPaise: bigint("discount_paise", { mode: "bigint" }).notNull().default(sql`0`),
  gstRateBps: integer("gst_rate_bps").notNull().default(0),
  taxPaise: bigint("tax_paise", { mode: "bigint" }).notNull().default(sql`0`),
  totalPaise: bigint("total_paise", { mode: "bigint" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId, table.position] }),
  foreignKey({ name: "invoice_item_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  check("invoice_item_amount_check", sql`${table.quantity} between 1 and 100000
    and ${table.unitPricePaise} > 0 and ${table.discountPaise} >= 0
    and ${table.discountPaise} < ${table.quantity} * ${table.unitPricePaise}
    and ${table.gstRateBps} between 0 and 4000 and ${table.kind} in ('product','service')
    and ${table.taxPaise} = round((${table.quantity} * ${table.unitPricePaise} - ${table.discountPaise})::numeric * ${table.gstRateBps} / 10000)
    and ${table.totalPaise} = ${table.quantity} * ${table.unitPricePaise} - ${table.discountPaise} + ${table.taxPaise}`),
]);

const binary = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const invoiceDocuments = payflow.table("invoice_documents", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  name: varchar({ length: 160 }).notNull(),
  mediaType: varchar("media_type", { length: 40 }).notNull(),
  sourceHash: varchar("source_hash", { length: 64 }).notNull(),
  size: integer().notNull(),
  content: binary().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId, table.id] }),
  unique("invoice_doc_hash_unique").on(table.organizationId, table.invoiceId, table.sourceHash),
  foreignKey({ name: "invoice_document_invoice_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
]);

export const invoiceCredits = payflow.table("invoice_credits", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  number: varchar({ length: 48 }).notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  taxPaise: bigint("tax_paise", { mode: "bigint" }).notNull(),
  reason: varchar({ length: 500 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId, table.id] }),
  unique("invoice_credit_key_unique").on(table.organizationId, table.idempotencyKey),
  unique("invoice_credit_number_unique").on(table.organizationId, table.number),
  check("invoice_credit_amount_check", sql`${table.amountPaise} > 0 and ${table.taxPaise} between 0 and ${table.amountPaise}`),
  foreignKey({ name: "invoice_credit_invoice_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
]);

export const recurringInvoices = payflow.table("recurring_invoices", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  actorId: text("actor_id").notNull(),
  frequencyMonths: integer("frequency_months").notNull(),
  anchorDay: integer("anchor_day").notNull(),
  nextRunOn: date("next_run_on").notNull(),
  active: boolean().notNull().default(true),
  lastDraftId: uuid("last_draft_id"),
  lastRunOn: date("last_run_on"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId] }),
  check("invoice_recurrence_frequency_check", sql`${table.frequencyMonths} in (1,3,12) and ${table.anchorDay} between 1 and 31`),
  check("invoice_recurrence_run_order_check", sql`${table.lastRunOn} is null or ${table.nextRunOn} > ${table.lastRunOn}`),
  index("invoice_recurring_due_idx").on(table.nextRunOn).where(sql`${table.active}`),
  foreignKey({ name: "invoice_recurring_invoice_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
]);

export const paymentMethods = ["bank_transfer", "upi", "cash", "cheque", "gateway", "other"] as const;
export const payments = payflow.table("payments", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  customerId: uuid("customer_id").notNull(),
  method: text().$type<typeof paymentMethods[number]>().notNull().default("other"),
  transactionReference: varchar("transaction_reference", { length: 160 }),
  recordedBy: text("recorded_by"),
  receivedOn: date("received_on").notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("payment_organization_idempotency_unique").on(table.organizationId, table.idempotencyKey),
  foreignKey({ name: "payment_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }),
  uniqueIndex("payment_reference_unique").on(table.organizationId, table.method, sql`lower(${table.transactionReference})`),
  index("payment_received_idx").on(table.organizationId, table.receivedOn, table.id),
  index("payment_customer_idx").on(table.organizationId, table.customerId),
  check("payment_method_check", sql`${table.method} in ('bank_transfer','upi','cash','cheque','gateway','other')`),
  check("payment_amount_check", sql`${table.amountPaise} > 0`),
]);

export const paymentAllocations = payflow.table("payment_allocations", {
  organizationId: uuid("organization_id").notNull(),
  paymentId: uuid("payment_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  effectiveOn: date("effective_on"),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.paymentId, table.invoiceId, table.id] }),
  foreignKey({ name: "allocation_payment_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  foreignKey({ name: "allocation_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  index("allocation_invoice_idx").on(table.organizationId, table.invoiceId),
  check("allocation_amount_check", sql`${table.amountPaise} > 0`),
]);

export const paymentActions = payflow.table("payment_actions", {
  organizationId: uuid("organization_id").notNull(),
  paymentId: uuid("payment_id").notNull(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  kind: text().$type<"allocate" | "reverse">().notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  reason: varchar({ length: 500 }),
  actorId: text("actor_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.kind, table.idempotencyKey] }),
  foreignKey({ name: "payment_action_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  uniqueIndex("payment_one_reversal").on(table.organizationId, table.paymentId).where(sql`${table.kind} = 'reverse'`),
  check("payment_action_check", sql`(${table.kind} = 'allocate' and ${table.reason} is null)
    or (${table.kind} = 'reverse' and length(trim(${table.reason})) > 0 and ${table.reason} is not null)`),
]);

export const paymentEvidence = payflow.table("payment_evidence", {
  organizationId: uuid("organization_id").notNull(),
  paymentId: uuid("payment_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  name: varchar({ length: 160 }).notNull(),
  mediaType: text("media_type").notNull(),
  size: integer().notNull(),
  sourceHash: varchar("source_hash", { length: 64 }).notNull(),
  content: binary().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.paymentId, table.id] }),
  foreignKey({ name: "payment_evidence_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  unique("payment_evidence_content_unique").on(table.organizationId, table.paymentId, table.sourceHash),
  check("payment_evidence_size_check", sql`${table.size} between 1 and 2097152 and octet_length(${table.content}) = ${table.size}`),
]);

export const bankImports = payflow.table("bank_imports", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  source: varchar({ length: 80 }).notNull(),
  fileHash: varchar("file_hash", { length: 64 }).notNull(),
  actorId: text("actor_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("bank_import_file_unique").on(table.organizationId, table.source, table.fileHash),
]);

export const bankStatuses = ["unmatched", "matched", "excluded", "duplicate"] as const;
export const bankTransactions = payflow.table("bank_transactions", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  importId: uuid("import_id").notNull(),
  rowNumber: integer("row_number").notNull(),
  source: varchar({ length: 80 }).notNull(),
  fingerprint: varchar({ length: 64 }).notNull(),
  postedOn: date("posted_on").notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  reference: varchar({ length: 160 }),
  description: varchar({ length: 600 }).notNull(),
  status: text({ enum: bankStatuses }).notNull().default("unmatched"),
  duplicateOf: uuid("duplicate_of"),
  paymentId: uuid("payment_id"),
  createdPayment: boolean("created_payment").notNull().default(false),
  revision: integer().notNull().default(0),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("bank_transaction_import_row_unique").on(table.organizationId, table.importId, table.rowNumber),
  uniqueIndex("bank_transaction_canonical_unique").on(table.organizationId, table.source, table.fingerprint)
    .where(sql`${table.duplicateOf} is null`),
  uniqueIndex("bank_transaction_payment_unique").on(table.organizationId, table.paymentId),
  index("bank_transaction_status_idx").on(table.organizationId, table.status, table.id),
  foreignKey({ name: "bank_transaction_import_tenant_fk", columns: [table.organizationId, table.importId],
    foreignColumns: [bankImports.organizationId, bankImports.id] }),
  foreignKey({ name: "bank_transaction_duplicate_tenant_fk", columns: [table.organizationId, table.duplicateOf],
    foreignColumns: [table.organizationId, table.id] }),
  foreignKey({ name: "bank_transaction_payment_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  check("bank_transaction_amount_check", sql`${table.amountPaise} <> 0`),
  check("bank_transaction_state_check", sql`(
    (${table.status} = 'matched' and ${table.paymentId} is not null and ${table.duplicateOf} is null and ${table.amountPaise} > 0)
    or (${table.status} = 'duplicate' and ${table.duplicateOf} is not null and ${table.paymentId} is null and not ${table.createdPayment})
    or (${table.status} in ('unmatched','excluded') and ${table.duplicateOf} is null and ${table.paymentId} is null and not ${table.createdPayment})
  )`),
]);

export const reconciliationEvents = payflow.table("reconciliation_events", {
  organizationId: uuid("organization_id").notNull(),
  transactionId: uuid("transaction_id").notNull(),
  sequence: integer().notNull(),
  idempotencyKey: uuid("idempotency_key").notNull(),
  requestHash: varchar("request_hash", { length: 64 }).notNull(),
  actorId: text("actor_id").notNull(),
  kind: text({ enum: ["matched", "unmatched", "rejected", "excluded", "restored", "note"] }).notNull(),
  suggestionId: varchar("suggestion_id", { length: 64 }),
  paymentId: uuid("payment_id"),
  note: varchar({ length: 500 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.transactionId, table.sequence] }),
  unique("reconciliation_event_key_unique").on(table.organizationId, table.idempotencyKey),
  foreignKey({ name: "reconciliation_event_bank_tenant_fk", columns: [table.organizationId, table.transactionId],
    foreignColumns: [bankTransactions.organizationId, bankTransactions.id] }),
  foreignKey({ name: "reconciliation_event_payment_tenant_fk", columns: [table.organizationId, table.paymentId],
    foreignColumns: [payments.organizationId, payments.id] }),
  check("reconciliation_event_kind_check", sql`${table.kind} in ('matched','unmatched','rejected','excluded','restored','note')`),
]);

export const activeDisputeStatuses = ["open", "in_review", "awaiting_customer", "negotiation", "escalated"] as const;
export const disputeStatuses = [...activeDisputeStatuses, "resolved", "closed", "rejected"] as const;
export const disputeCategories = ["invoice_amount", "quality", "delivery", "contract", "already_paid", "documentation", "refusal", "other"] as const;
export const disputePriorities = ["low", "normal", "high", "urgent"] as const;
export const disputeEvidenceKinds = ["invoice", "purchase_order", "contract", "delivery", "email", "payment", "other"] as const;

export const disputes = payflow.table("disputes", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  invoiceId: uuid("invoice_id").notNull(),
  reason: varchar({ length: 1000 }).notNull(),
  caseNumber: integer("case_number").generatedAlwaysAsIdentity(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }),
  category: text({ enum: disputeCategories }).notNull().default("other"),
  priority: text({ enum: disputePriorities }).notNull().default("normal"),
  assignee: text(),
  version: integer().notNull().default(1),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  status: text({ enum: disputeStatuses }).notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "dispute_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
  index("dispute_invoice_idx").on(table.organizationId, table.invoiceId, table.id),
  uniqueIndex("dispute_active_invoice_unique").on(table.organizationId, table.invoiceId)
    .where(sql`status IN ('open','in_review','awaiting_customer','negotiation','escalated')`),
  index("dispute_directory_idx").on(table.organizationId, table.status, table.updatedAt.desc(), table.id.desc()),
  unique("dispute_case_number_unique").on(table.organizationId, table.caseNumber),
  check("dispute_status_check", sql`${table.status} IN ('open','in_review','awaiting_customer','negotiation','escalated','resolved','closed','rejected')`),
  check("dispute_case_fields_check", sql`${table.version}>0 and (${table.amountPaise} is null or ${table.amountPaise}>0)
    and ${table.category} in ('invoice_amount','quality','delivery','contract','already_paid','documentation','refusal','other')
    and ${table.priority} in ('low','normal','high','urgent')`),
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

export const disputeEvidence = payflow.table("dispute_evidence", {
  organizationId: uuid("organization_id").notNull(),
  disputeId: uuid("dispute_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  kind: text({ enum: disputeEvidenceKinds }).notNull(),
  summary: varchar({ length: 600 }),
  name: varchar({ length: 160 }).notNull(),
  mediaType: varchar("media_type", { length: 40 }).notNull(),
  sourceHash: varchar("source_hash", { length: 64 }).notNull(),
  size: integer().notNull(),
  content: binary().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.disputeId, table.id] }),
  unique("dispute_evidence_hash_unique").on(table.organizationId, table.disputeId, table.kind, table.sourceHash),
  foreignKey({ name: "dispute_evidence_case_fk", columns: [table.organizationId, table.disputeId],
    foreignColumns: [disputes.organizationId, disputes.id] }).onDelete("cascade"),
  check("dispute_evidence_check", sql`${table.kind} in ('invoice','purchase_order','contract','delivery','email','payment','other')
    and ${table.size} between 1 and 2097152 and octet_length(${table.content})=${table.size}
    and ${table.mediaType} in ('application/pdf','image/png','image/jpeg')`),
]);

export const disputeActivity = payflow.table("dispute_activity", {
  organizationId: uuid("organization_id").notNull(),
  disputeId: uuid("dispute_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  kind: text({ enum: ["note", "inbound", "outbound", "draft"] }).notNull(),
  channel: text({ enum: ["email", "phone", "meeting", "other"] }),
  body: varchar({ length: 4000 }).notNull(),
  subject: varchar({ length: 200 }),
  recipient: varchar({ length: 254 }),
  strategy: text({ enum: ["request_evidence", "clarify_position", "discuss_settlement"] }),
  caseVersion: integer("case_version"),
  balancePaise: bigint("balance_paise", { mode: "bigint" }),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.disputeId, table.id] }),
  index("dispute_activity_date_idx").on(table.organizationId, table.disputeId, table.createdAt.desc(), table.id.desc()),
  foreignKey({ name: "dispute_activity_case_fk", columns: [table.organizationId, table.disputeId],
    foreignColumns: [disputes.organizationId, disputes.id] }).onDelete("cascade"),
  check("dispute_activity_kind_check", sql`${table.kind} in ('note','inbound','outbound','draft')
    and (${table.kind}='draft')=(${table.caseVersion} is not null and ${table.balancePaise} is not null and ${table.recipient} is not null
      and ${table.strategy} is not null and ${table.subject} is not null)
    and (${table.approvedAt} is null)=(${table.approvedBy} is null)`),
]);

export const disputeResolutions = payflow.table("dispute_resolutions", {
  organizationId: uuid("organization_id").notNull(),
  disputeId: uuid("dispute_id").notNull(),
  actorId: text("actor_id").notNull(),
  outcome: text({ enum: ["agreement", "corrected", "payment_verified", "withdrawn", "other"] }).notNull(),
  note: varchar({ length: 1000 }).notNull(),
  agreedPaise: bigint("agreed_paise", { mode: "bigint" }),
  dueOn: date("due_on"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.disputeId] }),
  foreignKey({ name: "dispute_resolution_case_fk", columns: [table.organizationId, table.disputeId],
    foreignColumns: [disputes.organizationId, disputes.id] }).onDelete("cascade"),
  check("dispute_resolution_terms_check", sql`(${table.outcome}='agreement' and ${table.agreedPaise} is not null and ${table.agreedPaise}>=0
    and ${table.dueOn} is not null) or (${table.outcome} in ('corrected','payment_verified','withdrawn','other')
    and ${table.agreedPaise} is null and ${table.dueOn} is null)`),
]);

export const riskCategories = ["low", "medium", "high", "insufficient"] as const;
export type RiskCategory = typeof riskCategories[number];
export type RiskFactor = {
  id: "late" | "overdue" | "unpaid" | "promises" | "disputes";
  weight: number; normalizedBps: number | null; contributionHundredths: number | null; reason: string;
};
export type RiskResult = { score: number | null; category: RiskCategory; minimum: number; maximum: number; factors: RiskFactor[] };
export type RiskInvoiceResult = RiskResult & { id: string; number: string; dueDate: string; outstandingPaise: string; daysOverdue: number };

export const riskThresholds = payflow.table("risk_thresholds", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  mediumFrom: integer("medium_from").notNull(),
  highFrom: integer("high_from").notNull(),
  revision: integer().notNull(),
}, (table) => [
  check("risk_threshold_range_check", sql`${table.mediumFrom} >= 1 and ${table.mediumFrom} < ${table.highFrom} and ${table.highFrom} <= 100`),
]);

export const riskAssessments = payflow.table("risk_assessments", {
  organizationId: uuid("organization_id").notNull(),
  customerId: uuid("customer_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  calculatedOn: date("calculated_on").notNull(),
  calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  version: varchar({ length: 48 }).notNull(),
  thresholdRevision: integer("threshold_revision").notNull(),
  mediumFrom: integer("medium_from").notNull(),
  highFrom: integer("high_from").notNull(),
  fingerprint: varchar({ length: 64 }).notNull(),
  score: integer(),
  category: text({ enum: riskCategories }).notNull(),
  outstandingPaise: bigint("outstanding_paise", { mode: "bigint" }).notNull(),
  result: jsonb().$type<RiskResult>().notNull(),
  invoiceResults: jsonb("invoice_results").$type<RiskInvoiceResult[]>().notNull(),
  behavior: jsonb().$type<{ settled: number; late: number; eligiblePromises: number; missedPromises: number }>().notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.customerId, table.id] }),
  index("risk_assessment_timeline_idx").on(table.organizationId, table.customerId, table.calculatedAt, table.id),
  index("risk_assessment_date_idx").on(table.organizationId, table.customerId, table.calculatedOn, table.calculatedAt),
  foreignKey({ name: "risk_assessment_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }).onDelete("cascade"),
  check("risk_assessment_score_check", sql`(${table.category} = 'insufficient' and ${table.score} is null)
    or (${table.category} in ('low','medium','high') and ${table.score} is not null and ${table.score} between 0 and 100)`),
]);

export const riskSchedules = payflow.table("risk_schedules", {
  organizationId: uuid("organization_id").notNull(),
  customerId: uuid("customer_id").notNull(),
  dueAt: timestamp("due_at", { withTimezone: true }),
  latestAssessmentId: uuid("latest_assessment_id"),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.customerId] }),
  index("risk_schedule_due_idx").on(table.dueAt, table.organizationId, table.customerId),
  foreignKey({ name: "risk_schedule_customer_tenant_fk", columns: [table.organizationId, table.customerId],
    foreignColumns: [customers.organizationId, customers.id] }).onDelete("cascade"),
  foreignKey({ name: "risk_schedule_snapshot_tenant_fk", columns: [table.organizationId, table.customerId, table.latestAssessmentId],
    foreignColumns: [riskAssessments.organizationId, riskAssessments.customerId, riskAssessments.id] }),
]);

export const auditEvents = payflow.table("audit_events", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  actorType: text("actor_type").notNull().default("user"),
  category: text().notNull().default("financial"),
  action: text().notNull(),
  resourceType: text("resource_type").notNull().default("record"),
  resourceId: uuid("resource_id").notNull(),
  status: text().notNull().default("succeeded"),
  correlationId: text("correlation_id"),
  previousValue: jsonb("previous_value").$type<Record<string, unknown> | null>(),
  updatedValue: jsonb("updated_value").$type<Record<string, unknown> | null>(),
  requestMetadata: jsonb("request_metadata").$type<Record<string, unknown>>().notNull().default({}),
  metadata: jsonb().$type<Record<string, string>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  index("audit_org_resource_idx").on(table.organizationId, table.resourceId),
  index("audit_report_action_date_idx").on(table.organizationId, table.action, table.createdAt),
  index("audit_org_date_id_idx").on(table.organizationId, table.createdAt, table.id),
  index("audit_org_category_date_idx").on(table.organizationId, table.category, table.createdAt),
  index("audit_org_actor_date_idx").on(table.organizationId, table.actorId, table.createdAt),
  index("audit_org_status_date_idx").on(table.organizationId, table.status, table.createdAt),
  index("audit_created_at_idx").on(table.createdAt),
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
  source: text({ enum: ["legacy", "manual", "scheduled"] }).notNull().default("legacy"),
  language: text({ enum: ["en", "ta"] }).notNull().default("en"),
  workflowTone: text("workflow_tone", { enum: ["auto", "formal"] }),
  outcome: varchar({ length: 40 }),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("collection_run_org_idempotency_unique").on(table.organizationId, table.idempotencyKey),
  index("collection_report_date_idx").on(table.organizationId, table.createdAt, table.id),
  foreignKey({ name: "collection_run_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }),
]);

export const followUpStatuses = ["scheduled", "running", "drafted", "review", "failed", "cancelled"] as const;
export const collectionFollowUps = payflow.table("collection_follow_ups", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  actorId: text("actor_id").notNull(),
  language: text({ enum: ["en", "ta"] }).notNull(),
  scheduledOn: date("scheduled_on").notNull(),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  status: text({ enum: followUpStatuses }).notNull().default("scheduled"),
  attempts: integer().notNull().default(0),
  runId: uuid("run_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId] }),
  index("collection_follow_up_due_idx").on(table.status, table.dueAt),
  foreignKey({ name: "collection_follow_up_invoice_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
  foreignKey({ name: "collection_follow_up_run_tenant_fk", columns: [table.organizationId, table.runId],
    foreignColumns: [collectionRuns.organizationId, collectionRuns.id] }),
  check("collection_follow_up_status_check", sql`${table.status} in ('scheduled','running','drafted','review','failed','cancelled')`),
]);

export const reminderDrafts = payflow.table("reminder_drafts", {
  organizationId: uuid("organization_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  runId: uuid("run_id").notNull(),
  revision: integer().notNull().default(1),
  recipient: varchar({ length: 254 }).notNull(),
  subject: varchar({ length: 200 }).notNull(),
  body: varchar({ length: 4000 }).notNull(),
  balanceAtDraft: bigint("balance_at_draft", { mode: "bigint" }),
  tone: text({ enum: ["friendly", "polite", "firm", "formal"] }),
  recommendedOn: date("recommended_on"),
  approvalRequestedAt: timestamp("approval_requested_at", { withTimezone: true }),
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

export const approvalTypes = ["reminder", "formal_communication", "reconciliation", "payment_reversal",
  "dispute_escalation", "workflow"] as const;
export const approvalStatuses = ["pending", "changes_requested", "approved", "rejected", "cancelled", "expired",
  "executing", "executed", "failed"] as const;
export const approvalRequests = payflow.table("approval_requests", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  type: text({ enum: approvalTypes }).notNull(),
  status: text({ enum: approvalStatuses }).notNull().default("pending"),
  resourceId: uuid("resource_id").notNull(),
  sourceKey: varchar("source_key", { length: 100 }),
  creationKey: uuid("creation_key"),
  createdBy: text("created_by").notNull(),
  assignedTo: text("assigned_to"),
  approvedBy: text("approved_by"),
  version: integer().notNull().default(1),
  priority: boolean().notNull().default(false),
  customerId: uuid("customer_id"),
  invoiceId: uuid("invoice_id"),
  agentRunId: uuid("agent_run_id"),
  amountPaise: varchar("amount_paise", { length: 32 }),
  deliveryId: uuid("delivery_id"),
  outcome: varchar({ length: 240 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("approval_request_source_unique").on(table.organizationId, table.sourceKey),
  unique("approval_request_creation_unique").on(table.organizationId, table.creationKey),
  uniqueIndex("approval_request_active_unique").on(table.organizationId, table.type, table.resourceId)
    .where(sql`${table.status} in ('pending','changes_requested','approved','executing')`),
  index("approval_request_worker_idx").on(table.status, table.updatedAt, table.id),
  index("approval_request_org_status_idx").on(table.organizationId, table.status),
  check("approval_request_status_check", sql`${table.status} in ('pending','changes_requested','approved','rejected','cancelled','expired','executing','executed','failed')`),
  check("approval_request_type_check", sql`${table.type} in ('reminder','formal_communication','reconciliation','payment_reversal','dispute_escalation','workflow')`),
]);

export const approvalVersions = payflow.table("approval_versions", {
  organizationId: uuid("organization_id").notNull(),
  requestId: uuid("request_id").notNull(),
  version: integer().notNull(),
  actorId: text("actor_id").notNull(),
  payload: jsonb().$type<Record<string, unknown>>().notNull(),
  evidence: jsonb().$type<Record<string, unknown>>().notNull(),
  fingerprint: varchar({ length: 64 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.requestId, table.version] }),
  foreignKey({ name: "approval_version_request_tenant_fk", columns: [table.organizationId, table.requestId],
    foreignColumns: [approvalRequests.organizationId, approvalRequests.id] }).onDelete("cascade"),
]);

export const approvalEvents = payflow.table("approval_events", {
  organizationId: uuid("organization_id").notNull(),
  requestId: uuid("request_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  version: integer().notNull(),
  actorId: text("actor_id").notNull(),
  action: varchar({ length: 32 }).notNull(),
  note: varchar({ length: 500 }),
  actionKey: uuid("action_key"),
  actionHash: varchar("action_hash", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.requestId, table.id] }),
  unique("approval_event_action_key_unique").on(table.organizationId, table.actionKey),
  foreignKey({ name: "approval_event_request_tenant_fk", columns: [table.organizationId, table.requestId, table.version],
    foreignColumns: [approvalVersions.organizationId, approvalVersions.requestId, approvalVersions.version] }).onDelete("cascade"),
]);

export * from "./identity.js";

export const actionCategories = ["overdue_invoice", "high_risk", "upcoming_deadline", "pending_approval", "unmatched_bank",
  "broken_promise", "unresolved_dispute", "cash_shortage", "failed_automation", "workflow_task"] as const;
export const actionPriorities = ["routine", "medium", "high", "critical"] as const;
export const actionStatuses = ["open", "in_progress", "snoozed", "completed", "dismissed", "resolved"] as const;

export const actionTasks = payflow.table("action_tasks", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  conditionKey: varchar("condition_key", { length: 96 }).notNull(),
  category: text({ enum: actionCategories }).notNull(),
  resourceId: uuid("resource_id").notNull(),
  customerId: uuid("customer_id"),
  invoiceId: uuid("invoice_id"),
  title: text().notNull(),
  description: text().notNull(),
  source: varchar({ length: 40 }).notNull(),
  amountPaise: numeric("amount_paise", { precision: 30, scale: 0 }),
  priority: text({ enum: actionPriorities }).notNull(),
  score: integer().notNull(),
  reasons: jsonb().$type<string[]>().notNull(),
  dueDate: date("due_date").notNull(),
  status: text({ enum: actionStatuses }).notNull().default("open"),
  conditionActive: boolean("condition_active").notNull().default(true),
  assignee: text(),
  snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
  recommendation: text(),
  recommendedAt: timestamp("recommended_at", { withTimezone: true }),
  episode: integer().notNull().default(1),
  version: integer().notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("action_task_condition_unique").on(table.organizationId, table.conditionKey),
  index("action_task_queue_idx").on(table.organizationId, table.status, table.score, table.dueDate, table.id),
  index("action_task_assignee_idx").on(table.organizationId, table.assignee, table.status),
  check("action_task_category_check", sql`${table.category} in ('overdue_invoice','high_risk','upcoming_deadline','pending_approval',
    'unmatched_bank','broken_promise','unresolved_dispute','cash_shortage','failed_automation','workflow_task')`),
  check("action_task_priority_check", sql`${table.priority} in ('routine','medium','high','critical') and ${table.score} between 0 and 100`),
  check("action_task_status_check", sql`${table.status} in ('open','in_progress','snoozed','completed','dismissed','resolved')
    and ((${table.status}='snoozed')=(${table.snoozedUntil} is not null))`),
  check("action_task_version_check", sql`${table.version}>0 and ${table.episode}>0 and (${table.amountPaise} is null or ${table.amountPaise}>=0)`),
]);

export const actionHistory = payflow.table("action_history", {
  organizationId: uuid("organization_id").notNull(),
  taskId: uuid("task_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id"),
  action: varchar({ length: 32 }).notNull(),
  version: integer().notNull(),
  episode: integer().notNull(),
  note: text(),
  assignee: text(),
  operationKey: uuid("operation_key"),
  requestHash: varchar("request_hash", { length: 64 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.taskId, table.id] }),
  foreignKey({ name: "action_history_tenant_fk", columns: [table.organizationId, table.taskId],
    foreignColumns: [actionTasks.organizationId, actionTasks.id] }).onDelete("cascade"),
  unique("action_history_operation_unique").on(table.organizationId, table.operationKey),
  index("action_history_task_date_idx").on(table.organizationId, table.taskId, table.createdAt),
]);

export const actionNotifications = payflow.table("action_notifications", {
  organizationId: uuid("organization_id").notNull(),
  taskId: uuid("task_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  recipient: text().notNull(),
  kind: varchar({ length: 24 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  readAt: timestamp("read_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  foreignKey({ name: "action_notification_tenant_fk", columns: [table.organizationId, table.taskId],
    foreignColumns: [actionTasks.organizationId, actionTasks.id] }).onDelete("cascade"),
  index("action_notification_inbox_idx").on(table.organizationId, table.recipient, table.readAt, table.createdAt),
]);

export const actionRefreshes = payflow.table("action_refreshes", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (table) => [index("action_refresh_due_idx").on(table.dueAt, table.organizationId)]);

export const actionCashPlans = payflow.table("action_cash_plans", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  cashPaise: bigint("cash_paise", { mode: "bigint" }).notNull(),
  outflowsPaise: bigint("outflows_paise", { mode: "bigint" }).notNull(),
  actorId: text("actor_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, (table) => [check("action_cash_plan_amount_check", sql`${table.cashPaise} >= 0 and ${table.outflowsPaise} >= 0`)]);

export const workflows = payflow.table("workflows", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  version: integer().notNull().default(1),
  name: varchar({ length: 120 }).notNull(),
  trigger: text().notNull(),
  actorId: text("actor_id").notNull(),
  activeSince: timestamp("active_since", { withTimezone: true }),
  nextAt: timestamp("next_at", { withTimezone: true }),
  scannedOn: date("scanned_on"),
  creationKey: uuid("creation_key").notNull(),
  creationHash: varchar("creation_hash", { length: 64 }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("workflow_create_key_unique").on(table.organizationId, table.creationKey),
  index("workflow_active_trigger_idx").on(table.organizationId, table.trigger).where(sql`${table.activeSince} is not null`),
  index("workflow_schedule_idx").on(table.nextAt).where(sql`${table.nextAt} is not null`),
]);

export const workflowVersions = payflow.table("workflow_versions", {
  organizationId: uuid("organization_id").notNull(),
  workflowId: uuid("workflow_id").notNull(),
  version: integer().notNull(),
  actorId: text("actor_id").notNull(),
  definition: jsonb().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.workflowId, table.version] }),
  foreignKey({ name: "workflow_version_tenant_fk", columns: [table.organizationId, table.workflowId],
    foreignColumns: [workflows.organizationId, workflows.id] }).onDelete("cascade"),
]);

export const workflowStatuses = ["queued", "running", "waiting_approval", "succeeded", "skipped", "failed", "cancelled"] as const;
export const workflowExecutions = payflow.table("workflow_executions", {
  organizationId: uuid("organization_id").notNull(),
  workflowId: uuid("workflow_id").notNull(),
  id: uuid().notNull().defaultRandom(),
  version: integer().notNull(),
  actorId: text("actor_id").notNull(),
  occurrence: text().notNull(),
  resourceId: uuid("resource_id"),
  invoiceId: uuid("invoice_id"),
  customerId: uuid("customer_id"),
  status: text({ enum: workflowStatuses }).notNull().default("queued"),
  cursor: integer().notNull().default(0),
  attempts: integer().notNull().default(0),
  matched: boolean(),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  deadline: timestamp({ withTimezone: true }).notNull().default(sql`clock_timestamp() + interval '38 days'`),
  collectionRunId: uuid("collection_run_id"),
  approvalRequestId: uuid("approval_request_id"),
  log: jsonb().$type<{ at: string; step: number; event: string; data?: Record<string, unknown> }[]>().notNull().default([]),
  error: text(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  unique("workflow_occurrence_unique").on(table.organizationId, table.workflowId, table.occurrence),
  index("workflow_history_idx").on(table.organizationId, table.workflowId, table.createdAt.desc(), table.id.desc()),
  index("workflow_execution_due_idx").on(table.availableAt).where(sql`${table.status} in ('queued','running','waiting_approval')`),
  foreignKey({ name: "workflow_execution_version_tenant_fk", columns: [table.organizationId, table.workflowId, table.version],
    foreignColumns: [workflowVersions.organizationId, workflowVersions.workflowId, workflowVersions.version] }).onDelete("cascade"),
  foreignKey({ name: "workflow_execution_collection_tenant_fk", columns: [table.organizationId, table.collectionRunId],
    foreignColumns: [collectionRuns.organizationId, collectionRuns.id] }),
  foreignKey({ name: "workflow_execution_approval_tenant_fk", columns: [table.organizationId, table.approvalRequestId],
    foreignColumns: [approvalRequests.organizationId, approvalRequests.id] }),
  check("workflow_execution_state_check", sql`${table.status} in ('queued','running','waiting_approval','succeeded','skipped','failed','cancelled')
    and ${table.cursor} between 0 and 16 and ${table.attempts} between 0 and 3`),
]);

export const cashCategories = ["salary", "rent", "supplier", "utilities", "software", "tax", "loan", "other", "income"] as const;
export const cashFrequencies = ["once", "weekly", "monthly", "quarterly", "yearly"] as const;

export const cashSettings = payflow.table("cash_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  version: integer().notNull().default(1),
  openingPaise: numeric("opening_paise", { precision: 30, scale: 0 }),
  baselineNetPaise: numeric("baseline_net_paise", { precision: 30, scale: 0 }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  assumptions: jsonb().$type<Record<string, { rateBps: number; delayDays: number }>>(),
}, (table) => [
  check("cash_confirmation_complete", sql`(${table.openingPaise} is null)=(${table.confirmedAt} is null)
    and (${table.baselineNetPaise} is null)=(${table.confirmedAt} is null) and ${table.version}>0`),
]);

export const cashEntries = payflow.table("cash_entries", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  name: varchar({ length: 120 }).notNull(),
  category: text({ enum: cashCategories }).notNull(),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  dueOn: date("due_on").notNull(),
  frequency: text({ enum: cashFrequencies }).notNull(),
  endsOn: date("ends_on"),
  version: integer().notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  index("cash_entry_due_idx").on(table.organizationId, table.dueOn),
  check("cash_entry_category_check", sql`${table.category} in ('salary','rent','supplier','utilities','software','tax','loan','other','income')`),
  check("cash_entry_schedule_check", sql`${table.frequency} in ('once','weekly','monthly','quarterly','yearly')
    and (${table.endsOn} is null or (${table.frequency}<>'once' and ${table.endsOn}>=${table.dueOn}))
    and ${table.amountPaise}>0 and ${table.version}>0 and (${table.category}<>'income' or ${table.frequency}='once')`),
]);

export const cashOccurrences = payflow.table("cash_occurrences", {
  organizationId: uuid("organization_id").notNull(),
  entryId: uuid("entry_id").notNull(),
  dueOn: date("due_on").notNull(),
  state: text({ enum: ["settled", "cancelled"] }).notNull(),
  settledOn: date("settled_on"),
  amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
  category: text({ enum: cashCategories }).notNull(),
  name: varchar({ length: 120 }).notNull(),
  actorId: text("actor_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.entryId, table.dueOn] }),
  foreignKey({ name: "cash_occurrence_entry_tenant_fk", columns: [table.organizationId, table.entryId],
    foreignColumns: [cashEntries.organizationId, cashEntries.id] }).onDelete("cascade"),
  index("cash_settlement_idx").on(table.organizationId, table.settledOn).where(sql`${table.state}='settled'`),
  check("cash_occurrence_state_check", sql`${table.state} in ('settled','cancelled')
    and (${table.state}='settled')=(${table.settledOn} is not null) and ${table.amountPaise}>0`),
]);

export const cashInvoiceDates = payflow.table("cash_invoice_dates", {
  organizationId: uuid("organization_id").notNull(),
  invoiceId: uuid("invoice_id").notNull(),
  expectedOn: date("expected_on").notNull(),
  actorId: text("actor_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.invoiceId] }),
  foreignKey({ name: "cash_invoice_date_tenant_fk", columns: [table.organizationId, table.invoiceId],
    foreignColumns: [invoices.organizationId, invoices.id] }).onDelete("cascade"),
]);

export const cashSnapshots = payflow.table("cash_snapshots", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  id: uuid().notNull().defaultRandom(),
  actorId: text("actor_id").notNull(),
  asOf: date("as_of").notNull(),
  days: integer().notNull(),
  report: jsonb().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.id] }),
  index("cash_snapshot_history_idx").on(table.organizationId, table.createdAt.desc(), table.id.desc()),
  check("cash_snapshot_horizon_check", sql`${table.days} in (7,30,60,90)`),
]);

export const cashCommands = payflow.table("cash_commands", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  key: uuid().notNull(),
  hash: varchar({ length: 64 }).notNull(),
  result: jsonb().notNull(),
}, (table) => [primaryKey({ columns: [table.organizationId, table.key] })]);

export const reportConfigurations = payflow.table("report_configurations", {
  organizationId: uuid("organization_id").notNull(),
  actorId: text("actor_id").notNull(),
  id: uuid().defaultRandom().notNull(),
  name: varchar({ length: 80 }).notNull(),
  kind: text().notNull(),
  filters: jsonb().notNull(),
  nextAt: timestamp("next_at", { withTimezone: true }),
  generatedAt: timestamp("generated_at", { withTimezone: true }),
  summary: jsonb(),
}, (t) => [
  primaryKey({ columns: [t.organizationId, t.actorId, t.id] }),
  unique("report_config_name").on(t.organizationId, t.actorId, t.name),
  foreignKey({ columns: [t.organizationId, t.actorId], foreignColumns: [member.organizationId, member.userId] }).onDelete("cascade"),
  index("report_config_due").on(t.nextAt).where(sql`${t.nextAt} is not null`),
]);
