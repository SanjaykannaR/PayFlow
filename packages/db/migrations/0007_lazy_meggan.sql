CREATE TABLE "payflow"."collection_runs" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"capability_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_runs_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "collection_runs_capability_hash_unique" UNIQUE("capability_hash")
);
--> statement-breakpoint
CREATE TABLE "payflow"."reminder_drafts" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"recipient" varchar(254) NOT NULL,
	"subject" varchar(200) NOT NULL,
	"body" varchar(4000) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_drafts_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "reminder_draft_run_unique" UNIQUE("organization_id","run_id")
);
--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD CONSTRAINT "collection_run_invoice_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_drafts" ADD CONSTRAINT "reminder_draft_run_tenant_fk" FOREIGN KEY ("organization_id","run_id") REFERENCES "payflow"."collection_runs"("organization_id","id") ON DELETE no action ON UPDATE no action;