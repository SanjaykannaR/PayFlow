CREATE TABLE "payflow"."dispute_activity" (
	"organization_id" uuid NOT NULL,
	"dispute_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"channel" text,
	"body" varchar(4000) NOT NULL,
	"subject" varchar(200),
	"recipient" varchar(254),
	"strategy" text,
	"case_version" integer,
	"balance_paise" bigint,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispute_activity_organization_id_dispute_id_id_pk" PRIMARY KEY("organization_id","dispute_id","id"),
	CONSTRAINT "dispute_activity_kind_check" CHECK ("payflow"."dispute_activity"."kind" in ('note','inbound','outbound','draft')
    and ("payflow"."dispute_activity"."kind"='draft')=("payflow"."dispute_activity"."case_version" is not null and "payflow"."dispute_activity"."balance_paise" is not null and "payflow"."dispute_activity"."recipient" is not null
      and "payflow"."dispute_activity"."strategy" is not null and "payflow"."dispute_activity"."subject" is not null)
    and ("payflow"."dispute_activity"."approved_at" is null)=("payflow"."dispute_activity"."approved_by" is null))
);
--> statement-breakpoint
CREATE TABLE "payflow"."dispute_evidence" (
	"organization_id" uuid NOT NULL,
	"dispute_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"summary" varchar(600),
	"name" varchar(160) NOT NULL,
	"media_type" varchar(40) NOT NULL,
	"source_hash" varchar(64) NOT NULL,
	"size" integer NOT NULL,
	"content" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispute_evidence_organization_id_dispute_id_id_pk" PRIMARY KEY("organization_id","dispute_id","id"),
	CONSTRAINT "dispute_evidence_hash_unique" UNIQUE("organization_id","dispute_id","kind","source_hash"),
	CONSTRAINT "dispute_evidence_check" CHECK ("payflow"."dispute_evidence"."kind" in ('invoice','purchase_order','contract','delivery','email','payment','other')
    and "payflow"."dispute_evidence"."size" between 1 and 2097152 and octet_length("payflow"."dispute_evidence"."content")="payflow"."dispute_evidence"."size"
    and "payflow"."dispute_evidence"."media_type" in ('application/pdf','image/png','image/jpeg'))
);
--> statement-breakpoint
CREATE TABLE "payflow"."dispute_resolutions" (
	"organization_id" uuid NOT NULL,
	"dispute_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"outcome" text NOT NULL,
	"note" varchar(1000) NOT NULL,
	"agreed_paise" bigint,
	"due_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispute_resolutions_organization_id_dispute_id_pk" PRIMARY KEY("organization_id","dispute_id"),
	CONSTRAINT "dispute_resolution_terms_check" CHECK (("payflow"."dispute_resolutions"."outcome"='agreement' and "payflow"."dispute_resolutions"."agreed_paise" is not null and "payflow"."dispute_resolutions"."agreed_paise">=0
    and "payflow"."dispute_resolutions"."due_on" is not null) or ("payflow"."dispute_resolutions"."outcome" in ('corrected','payment_verified','withdrawn','other')
    and "payflow"."dispute_resolutions"."agreed_paise" is null and "payflow"."dispute_resolutions"."due_on" is null))
);
--> statement-breakpoint
ALTER TABLE "payflow"."disputes" DROP CONSTRAINT "dispute_status_check";--> statement-breakpoint
DROP INDEX "payflow"."dispute_active_invoice_unique";--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "case_number" integer NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "payflow"."disputes_case_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "amount_paise" bigint;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "category" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "assignee" text;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."dispute_activity" ADD CONSTRAINT "dispute_activity_case_fk" FOREIGN KEY ("organization_id","dispute_id") REFERENCES "payflow"."disputes"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."dispute_evidence" ADD CONSTRAINT "dispute_evidence_case_fk" FOREIGN KEY ("organization_id","dispute_id") REFERENCES "payflow"."disputes"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."dispute_resolutions" ADD CONSTRAINT "dispute_resolution_case_fk" FOREIGN KEY ("organization_id","dispute_id") REFERENCES "payflow"."disputes"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dispute_activity_date_idx" ON "payflow"."dispute_activity" USING btree ("organization_id","dispute_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "dispute_directory_idx" ON "payflow"."disputes" USING btree ("organization_id","status","updated_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "dispute_active_invoice_unique" ON "payflow"."disputes" USING btree ("organization_id","invoice_id") WHERE status IN ('open','in_review','awaiting_customer','negotiation','escalated');--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD CONSTRAINT "dispute_case_number_unique" UNIQUE("organization_id","case_number");--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD CONSTRAINT "dispute_case_fields_check" CHECK ("payflow"."disputes"."version">0 and ("payflow"."disputes"."amount_paise" is null or "payflow"."disputes"."amount_paise">0)
    and "payflow"."disputes"."category" in ('invoice_amount','quality','delivery','contract','already_paid','documentation','refusal','other')
    and "payflow"."disputes"."priority" in ('low','normal','high','urgent'));--> statement-breakpoint
ALTER TABLE "payflow"."disputes" ADD CONSTRAINT "dispute_status_check" CHECK ("payflow"."disputes"."status" IN ('open','in_review','awaiting_customer','negotiation','escalated','resolved','closed','rejected'));
--> statement-breakpoint
UPDATE payflow.disputes d SET resolved_at=coalesce(
  (SELECT h.created_at FROM payflow.dispute_history h WHERE h.organization_id=d.organization_id
    AND h.dispute_id=d.id AND h.to_status='resolved' ORDER BY h.sequence LIMIT 1), d.updated_at)
WHERE d.status='resolved';
