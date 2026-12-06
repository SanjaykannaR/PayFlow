CREATE TABLE "payflow"."approval_events" (
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"actor_id" text NOT NULL,
	"action" varchar(32) NOT NULL,
	"note" varchar(500),
	"action_key" uuid,
	"action_hash" varchar(64),
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "approval_events_organization_id_request_id_id_pk" PRIMARY KEY("organization_id","request_id","id"),
	CONSTRAINT "approval_event_action_key_unique" UNIQUE("organization_id","action_key")
);
--> statement-breakpoint
CREATE TABLE "payflow"."approval_requests" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"resource_id" uuid NOT NULL,
	"source_key" varchar(100),
	"creation_key" uuid,
	"created_by" text NOT NULL,
	"assigned_to" text,
	"approved_by" text,
	"version" integer DEFAULT 1 NOT NULL,
	"priority" boolean DEFAULT false NOT NULL,
	"customer_id" uuid,
	"invoice_id" uuid,
	"agent_run_id" uuid,
	"amount_paise" varchar(32),
	"delivery_id" uuid,
	"outcome" varchar(240),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_requests_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "approval_request_source_unique" UNIQUE("organization_id","source_key"),
	CONSTRAINT "approval_request_creation_unique" UNIQUE("organization_id","creation_key"),
	CONSTRAINT "approval_request_status_check" CHECK ("payflow"."approval_requests"."status" in ('pending','changes_requested','approved','rejected','cancelled','expired','executing','executed','failed')),
	CONSTRAINT "approval_request_type_check" CHECK ("payflow"."approval_requests"."type" in ('reminder','formal_communication','reconciliation','payment_reversal','dispute_escalation','workflow'))
);
--> statement-breakpoint
CREATE TABLE "payflow"."approval_versions" (
	"organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"actor_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"evidence" jsonb NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_versions_organization_id_request_id_version_pk" PRIMARY KEY("organization_id","request_id","version")
);
--> statement-breakpoint
ALTER TABLE "payflow"."approval_events" ADD CONSTRAINT "approval_event_request_tenant_fk" FOREIGN KEY ("organization_id","request_id","version") REFERENCES "payflow"."approval_versions"("organization_id","request_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."approval_requests" ADD CONSTRAINT "approval_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."approval_versions" ADD CONSTRAINT "approval_version_request_tenant_fk" FOREIGN KEY ("organization_id","request_id") REFERENCES "payflow"."approval_requests"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_request_active_unique" ON "payflow"."approval_requests" USING btree ("organization_id","type","resource_id") WHERE "payflow"."approval_requests"."status" in ('pending','changes_requested','approved','executing');--> statement-breakpoint
CREATE INDEX "approval_request_worker_idx" ON "payflow"."approval_requests" USING btree ("status","updated_at","id");--> statement-breakpoint
CREATE INDEX "approval_request_org_status_idx" ON "payflow"."approval_requests" USING btree ("organization_id","status");