CREATE TABLE "payflow"."payment_allocations" (
	"organization_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "payment_allocations_organization_id_payment_id_invoice_id_pk" PRIMARY KEY("organization_id","payment_id","invoice_id"),
	CONSTRAINT "allocation_amount_check" CHECK ("payflow"."payment_allocations"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "payflow"."payments" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"received_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "payment_organization_idempotency_unique" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "payment_amount_check" CHECK ("payflow"."payments"."amount_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" ADD CONSTRAINT "allocation_payment_tenant_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "payflow"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" ADD CONSTRAINT "allocation_invoice_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD CONSTRAINT "payments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "allocation_invoice_idx" ON "payflow"."payment_allocations" USING btree ("organization_id","invoice_id");