CREATE TABLE "payflow"."audit_events" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"action" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"metadata" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_organization_id_id_pk" PRIMARY KEY("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."invoice_items" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"description" varchar(240) NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	CONSTRAINT "invoice_items_organization_id_invoice_id_position_pk" PRIMARY KEY("organization_id","invoice_id","position"),
	CONSTRAINT "invoice_item_amount_check" CHECK ("payflow"."invoice_items"."quantity" BETWEEN 1 AND 100000
    AND "payflow"."invoice_items"."unit_price_paise" > 0 AND "payflow"."invoice_items"."total_paise" = "payflow"."invoice_items"."quantity" * "payflow"."invoice_items"."unit_price_paise")
);
--> statement-breakpoint
CREATE TABLE "payflow"."invoices" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"number" varchar(48) NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"due_date" date NOT NULL,
	"total_paise" bigint NOT NULL,
	"balance_paise" bigint NOT NULL,
	"issued_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "invoice_organization_number_unique" UNIQUE("organization_id","number"),
	CONSTRAINT "invoice_balance_check" CHECK ("payflow"."invoices"."total_paise" > 0 AND "payflow"."invoices"."balance_paise" BETWEEN 0 AND "payflow"."invoices"."total_paise"),
	CONSTRAINT "invoice_status_check" CHECK (("payflow"."invoices"."status" = 'draft' AND "payflow"."invoices"."issued_at" IS NULL) OR
    ("payflow"."invoices"."status" = 'issued' AND "payflow"."invoices"."issued_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD CONSTRAINT "audit_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invoice_items" ADD CONSTRAINT "invoice_item_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD CONSTRAINT "invoices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD CONSTRAINT "invoice_customer_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_org_resource_idx" ON "payflow"."audit_events" USING btree ("organization_id","resource_id");