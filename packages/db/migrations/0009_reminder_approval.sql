CREATE TABLE "payflow"."reminder_approvals" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"draft_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"recipient" varchar(254) NOT NULL,
	"subject" varchar(200) NOT NULL,
	"body" varchar(4000) NOT NULL,
	"actor_id" text NOT NULL,
	"invalidated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_approvals_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "reminder_approval_revision_unique" UNIQUE("organization_id","draft_id","revision")
);
--> statement-breakpoint
CREATE TABLE "payflow"."reminder_draft_history" (
	"organization_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"recipient" varchar(254) NOT NULL,
	"subject" varchar(200) NOT NULL,
	"body" varchar(4000) NOT NULL,
	CONSTRAINT "reminder_draft_history_organization_id_draft_id_revision_pk" PRIMARY KEY("organization_id","draft_id","revision")
);
--> statement-breakpoint
ALTER TABLE "payflow"."reminder_approvals" ADD CONSTRAINT "reminder_approval_draft_tenant_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "payflow"."reminder_drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_draft_history" ADD CONSTRAINT "reminder_history_draft_tenant_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "payflow"."reminder_drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;