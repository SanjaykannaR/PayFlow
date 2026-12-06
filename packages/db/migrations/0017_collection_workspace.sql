CREATE TABLE "payflow"."collection_follow_ups" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"language" text NOT NULL,
	"scheduled_on" date NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"run_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_follow_ups_organization_id_invoice_id_pk" PRIMARY KEY("organization_id","invoice_id"),
	CONSTRAINT "collection_follow_up_status_check" CHECK ("payflow"."collection_follow_ups"."status" in ('scheduled','running','drafted','review','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "source" text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "language" text DEFAULT 'en' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "outcome" varchar(40);--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "prompt_tokens" integer;--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "completion_tokens" integer;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_drafts" ADD COLUMN "balance_at_draft" bigint;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_drafts" ADD COLUMN "tone" text;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_drafts" ADD COLUMN "recommended_on" date;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_drafts" ADD COLUMN "approval_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."collection_follow_ups" ADD CONSTRAINT "collection_follow_up_invoice_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."collection_follow_ups" ADD CONSTRAINT "collection_follow_up_run_tenant_fk" FOREIGN KEY ("organization_id","run_id") REFERENCES "payflow"."collection_runs"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_follow_up_due_idx" ON "payflow"."collection_follow_ups" USING btree ("status","due_at");