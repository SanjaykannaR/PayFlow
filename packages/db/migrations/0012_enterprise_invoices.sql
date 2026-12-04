CREATE TABLE "payflow"."invoice_credits" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"number" varchar(48) NOT NULL,
	"amount_paise" bigint NOT NULL,
	"tax_paise" bigint NOT NULL,
	"reason" varchar(500) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_credits_organization_id_invoice_id_id_pk" PRIMARY KEY("organization_id","invoice_id","id"),
	CONSTRAINT "invoice_credit_key_unique" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "invoice_credit_number_unique" UNIQUE("organization_id","number"),
	CONSTRAINT "invoice_credit_amount_check" CHECK ("payflow"."invoice_credits"."amount_paise" > 0 and "payflow"."invoice_credits"."tax_paise" between 0 and "payflow"."invoice_credits"."amount_paise")
);
--> statement-breakpoint
CREATE TABLE "payflow"."invoice_documents" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"media_type" varchar(40) NOT NULL,
	"source_hash" varchar(64) NOT NULL,
	"size" integer NOT NULL,
	"content" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_documents_organization_id_invoice_id_id_pk" PRIMARY KEY("organization_id","invoice_id","id"),
	CONSTRAINT "invoice_doc_hash_unique" UNIQUE("organization_id","invoice_id","source_hash")
);
--> statement-breakpoint
CREATE TABLE "payflow"."invoice_number_sequences" (
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"last_number" integer NOT NULL,
	CONSTRAINT "invoice_number_sequences_organization_id_kind_pk" PRIMARY KEY("organization_id","kind")
);
--> statement-breakpoint
CREATE TABLE "payflow"."recurring_invoices" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"frequency_months" integer NOT NULL,
	"anchor_day" integer NOT NULL,
	"next_run_on" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_draft_id" uuid,
	CONSTRAINT "recurring_invoices_organization_id_invoice_id_pk" PRIMARY KEY("organization_id","invoice_id"),
	CONSTRAINT "invoice_recurrence_frequency_check" CHECK ("payflow"."recurring_invoices"."frequency_months" in (1,3,12) and "payflow"."recurring_invoices"."anchor_day" between 1 and 31)
);
--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" DROP CONSTRAINT "invoice_item_amount_check";--> statement-breakpoint
ALTER TABLE "payflow"."invoices" DROP CONSTRAINT "invoice_status_check";--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD COLUMN "kind" text DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD COLUMN "tax_code" varchar(8);--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD COLUMN "discount_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD COLUMN "gst_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD COLUMN "tax_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "tax_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "discount_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "gst_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "notes" varchar(2000);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "seller_gstin" varchar(15);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "seller_address" varchar(650);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "place_of_supply" varchar(120);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "parties" jsonb;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "source_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "closure_reason" varchar(500);--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "write_off_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "payflow"."invoices" i
SET "parties" = jsonb_build_object('seller', o.name, 'buyer', coalesce(c.company_name, c.name),
  'buyerGstin', c.gstin, 'buyerAddress', c.billing_address)
FROM "payflow"."organizations" o, "payflow"."customers" c
WHERE i.status = 'issued' AND i.organization_id = o.id AND c.organization_id = i.organization_id
  AND c.id = i.customer_id;
--> statement-breakpoint
ALTER TABLE "payflow"."invoice_credits" ADD CONSTRAINT "invoice_credit_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_documents" ADD CONSTRAINT "invoice_document_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_number_sequences" ADD CONSTRAINT "invoice_number_sequences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."recurring_invoices" ADD CONSTRAINT "invoice_recurring_invoice_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_recurring_due_idx" ON "payflow"."recurring_invoices" USING btree ("next_run_on") WHERE "payflow"."recurring_invoices"."active";--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD CONSTRAINT "invoice_org_source_unique" UNIQUE("organization_id","source_hash");--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD CONSTRAINT "invoice_item_amount_check" CHECK ("payflow"."invoice_items"."quantity" between 1 and 100000
    and "payflow"."invoice_items"."unit_price_paise" > 0 and "payflow"."invoice_items"."discount_paise" >= 0
    and "payflow"."invoice_items"."discount_paise" < "payflow"."invoice_items"."quantity" * "payflow"."invoice_items"."unit_price_paise"
    and "payflow"."invoice_items"."gst_rate_bps" between 0 and 4000 and "payflow"."invoice_items"."kind" in ('product','service')
    and "payflow"."invoice_items"."tax_paise" = round(("payflow"."invoice_items"."quantity" * "payflow"."invoice_items"."unit_price_paise" - "payflow"."invoice_items"."discount_paise")::numeric * "payflow"."invoice_items"."gst_rate_bps" / 10000)
    and "payflow"."invoice_items"."total_paise" = "payflow"."invoice_items"."quantity" * "payflow"."invoice_items"."unit_price_paise" - "payflow"."invoice_items"."discount_paise" + "payflow"."invoice_items"."tax_paise");--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD CONSTRAINT "invoice_tax_check" CHECK ("payflow"."invoices"."tax_paise" between 0 and "payflow"."invoices"."total_paise"
    and "payflow"."invoices"."discount_paise" >= 0 and "payflow"."invoices"."gst_mode" in ('none','intra','union','inter'));--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD CONSTRAINT "invoice_status_check" CHECK (("payflow"."invoices"."status" = 'draft' and "payflow"."invoices"."issued_at" is null and "payflow"."invoices"."closed_at" is null) or
    ("payflow"."invoices"."status" = 'issued' and "payflow"."invoices"."issued_at" is not null and "payflow"."invoices"."closed_at" is null) or
    ("payflow"."invoices"."status" = 'cancelled' and "payflow"."invoices"."closed_at" is not null and "payflow"."invoices"."balance_paise" = 0) or
    ("payflow"."invoices"."status" = 'written_off' and "payflow"."invoices"."issued_at" is not null and "payflow"."invoices"."closed_at" is not null and "payflow"."invoices"."balance_paise" = 0));
