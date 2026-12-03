CREATE TABLE "payflow"."reminder_deliveries" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"approval_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_deliveries_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "reminder_delivery_approval_unique" UNIQUE("organization_id","approval_id"),
	CONSTRAINT "reminder_delivery_key_unique" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "reminder_delivery_status_check" CHECK ("payflow"."reminder_deliveries"."status" in ('queued', 'sending', 'sent', 'failed', 'blocked', 'uncertain'))
);
--> statement-breakpoint
CREATE TABLE "payflow"."reminder_delivery_attempts" (
	"organization_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "reminder_delivery_attempts_organization_id_delivery_id_pk" PRIMARY KEY("organization_id","delivery_id")
);
--> statement-breakpoint
ALTER TABLE "payflow"."reminder_deliveries" ADD CONSTRAINT "reminder_delivery_approval_tenant_fk" FOREIGN KEY ("organization_id","approval_id") REFERENCES "payflow"."reminder_approvals"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."reminder_delivery_attempts" ADD CONSTRAINT "reminder_attempt_delivery_tenant_fk" FOREIGN KEY ("organization_id","delivery_id") REFERENCES "payflow"."reminder_deliveries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reminder_delivery_queue_idx" ON "payflow"."reminder_deliveries" USING btree ("status","updated_at");