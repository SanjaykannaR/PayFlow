CREATE TABLE "payflow"."customer_contacts" (
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"email" varchar(254),
	"phone" varchar(32),
	"role" varchar(80),
	CONSTRAINT "customer_contacts_organization_id_customer_id_id_pk" PRIMARY KEY("organization_id","customer_id","id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."customer_notes" (
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"body" varchar(2000) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_notes_organization_id_customer_id_id_pk" PRIMARY KEY("organization_id","customer_id","id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."payment_promises" (
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"due_date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"note" varchar(500),
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_on" date,
	CONSTRAINT "payment_promises_organization_id_customer_id_id_pk" PRIMARY KEY("organization_id","customer_id","id"),
	CONSTRAINT "payment_promise_amount_check" CHECK ("payflow"."payment_promises"."amount_paise" > 0),
	CONSTRAINT "payment_promise_status_check" CHECK (("payflow"."payment_promises"."status" = 'open' and "payflow"."payment_promises"."resolved_on" is null)
    or ("payflow"."payment_promises"."status" in ('kept','cancelled') and "payflow"."payment_promises"."resolved_on" is not null))
);
--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "company_name" varchar(160);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "contact_person" varchar(160);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "phone" varchar(32);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "gstin" varchar(15);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "billing_address" varchar(650);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "payment_terms_days" integer;--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "credit_limit_paise" bigint;--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "collection_preference" text DEFAULT 'email' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."customer_contacts" ADD CONSTRAINT "customer_contact_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."customer_notes" ADD CONSTRAINT "customer_note_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."payment_promises" ADD CONSTRAINT "payment_promise_customer_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_org_customer_idx" ON "payflow"."invoices" USING btree ("organization_id","customer_id");--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD CONSTRAINT "customer_org_gstin_unique" UNIQUE("organization_id","gstin");--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD CONSTRAINT "customer_credit_limit_check" CHECK ("payflow"."customers"."credit_limit_paise" > 0);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD CONSTRAINT "customer_payment_terms_check" CHECK ("payflow"."customers"."payment_terms_days" between 0 and 365);--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD CONSTRAINT "customer_collection_preference_check" CHECK ("payflow"."customers"."collection_preference" in ('email','paused'));