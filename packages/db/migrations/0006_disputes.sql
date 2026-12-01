CREATE TABLE "payflow"."dispute_history" (
	"organization_id" uuid NOT NULL,
	"dispute_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"actor_id" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"note" varchar(1000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispute_history_organization_id_dispute_id_sequence_pk" PRIMARY KEY("organization_id","dispute_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "payflow"."disputes" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"reason" varchar(1000) NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "disputes_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "dispute_status_check" CHECK ("payflow"."disputes"."status" IN ('open', 'in_review', 'resolved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "payflow"."dispute_history" ADD CONSTRAINT "dispute_history_tenant_fk" FOREIGN KEY ("organization_id","dispute_id") REFERENCES "payflow"."disputes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD CONSTRAINT "dispute_invoice_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dispute_invoice_idx" ON "payflow"."disputes" USING btree ("organization_id","invoice_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "dispute_active_invoice_unique" ON "payflow"."disputes" USING btree ("organization_id","invoice_id") WHERE status IN ('open', 'in_review');