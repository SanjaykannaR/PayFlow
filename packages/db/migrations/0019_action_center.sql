CREATE TABLE "payflow"."action_cash_plans" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"cash_paise" bigint NOT NULL,
	"outflows_paise" bigint NOT NULL,
	"actor_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "action_cash_plan_amount_check" CHECK ("payflow"."action_cash_plans"."cash_paise" >= 0 and "payflow"."action_cash_plans"."outflows_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payflow"."action_history" (
	"organization_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text,
	"action" varchar(32) NOT NULL,
	"version" integer NOT NULL,
	"episode" integer NOT NULL,
	"note" text,
	"assignee" text,
	"operation_key" uuid,
	"request_hash" varchar(64),
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "action_history_organization_id_task_id_id_pk" PRIMARY KEY("organization_id","task_id","id"),
	CONSTRAINT "action_history_operation_unique" UNIQUE("organization_id","operation_key")
);
--> statement-breakpoint
CREATE TABLE "payflow"."action_notifications" (
	"organization_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"recipient" text NOT NULL,
	"kind" varchar(24) NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "action_notifications_organization_id_id_pk" PRIMARY KEY("organization_id","id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."action_refreshes" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"due_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payflow"."action_tasks" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"condition_key" varchar(96) NOT NULL,
	"category" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"customer_id" uuid,
	"invoice_id" uuid,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"source" varchar(40) NOT NULL,
	"amount_paise" numeric(30, 0),
	"priority" text NOT NULL,
	"score" integer NOT NULL,
	"reasons" jsonb NOT NULL,
	"due_date" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"condition_active" boolean DEFAULT true NOT NULL,
	"assignee" text,
	"snoozed_until" timestamp with time zone,
	"recommendation" text,
	"recommended_at" timestamp with time zone,
	"episode" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_tasks_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "action_task_condition_unique" UNIQUE("organization_id","condition_key"),
	CONSTRAINT "action_task_category_check" CHECK ("payflow"."action_tasks"."category" in ('overdue_invoice','high_risk','upcoming_deadline','pending_approval',
    'unmatched_bank','broken_promise','unresolved_dispute','cash_shortage','failed_automation')),
	CONSTRAINT "action_task_priority_check" CHECK ("payflow"."action_tasks"."priority" in ('routine','medium','high','critical') and "payflow"."action_tasks"."score" between 0 and 100),
	CONSTRAINT "action_task_status_check" CHECK ("payflow"."action_tasks"."status" in ('open','in_progress','snoozed','completed','dismissed','resolved')
    and (("payflow"."action_tasks"."status"='snoozed')=("payflow"."action_tasks"."snoozed_until" is not null))),
	CONSTRAINT "action_task_version_check" CHECK ("payflow"."action_tasks"."version">0 and "payflow"."action_tasks"."episode">0 and ("payflow"."action_tasks"."amount_paise" is null or "payflow"."action_tasks"."amount_paise">=0))
);
--> statement-breakpoint
ALTER TABLE "payflow"."action_cash_plans" ADD CONSTRAINT "action_cash_plans_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."action_history" ADD CONSTRAINT "action_history_tenant_fk" FOREIGN KEY ("organization_id","task_id") REFERENCES "payflow"."action_tasks"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."action_notifications" ADD CONSTRAINT "action_notification_tenant_fk" FOREIGN KEY ("organization_id","task_id") REFERENCES "payflow"."action_tasks"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."action_refreshes" ADD CONSTRAINT "action_refreshes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."action_tasks" ADD CONSTRAINT "action_tasks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_history_task_date_idx" ON "payflow"."action_history" USING btree ("organization_id","task_id","created_at");--> statement-breakpoint
CREATE INDEX "action_notification_inbox_idx" ON "payflow"."action_notifications" USING btree ("organization_id","recipient","read_at","created_at");--> statement-breakpoint
CREATE INDEX "action_refresh_due_idx" ON "payflow"."action_refreshes" USING btree ("due_at","organization_id");--> statement-breakpoint
CREATE INDEX "action_task_queue_idx" ON "payflow"."action_tasks" USING btree ("organization_id","status","score","due_date","id");--> statement-breakpoint
CREATE INDEX "action_task_assignee_idx" ON "payflow"."action_tasks" USING btree ("organization_id","assignee","status");
--> statement-breakpoint
CREATE FUNCTION payflow.queue_action_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tenant uuid;
BEGIN
  IF TG_TABLE_NAME = 'organizations' THEN tenant := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN tenant := OLD.organization_id;
  ELSE tenant := NEW.organization_id;
  END IF;
  INSERT INTO payflow.action_refreshes (organization_id)
    SELECT id FROM payflow.organizations WHERE id=tenant
    ON CONFLICT (organization_id) DO UPDATE SET due_at=excluded.due_at
    WHERE payflow.action_refreshes.due_at>excluded.due_at;
  RETURN NULL;
END
$$;
--> statement-breakpoint
INSERT INTO payflow.action_refreshes (organization_id) SELECT id FROM payflow.organizations;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_organization AFTER INSERT ON payflow.organizations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_invoices AFTER INSERT OR UPDATE OR DELETE ON payflow.invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_customers AFTER INSERT OR UPDATE OR DELETE ON payflow.customers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_payment_promises AFTER INSERT OR UPDATE OR DELETE ON payflow.payment_promises
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_risk_schedules AFTER INSERT OR UPDATE OR DELETE ON payflow.risk_schedules
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_disputes AFTER INSERT OR UPDATE OR DELETE ON payflow.disputes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_bank_transactions AFTER INSERT OR UPDATE OR DELETE ON payflow.bank_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_approval_requests AFTER INSERT OR UPDATE OR DELETE ON payflow.approval_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_reminder_drafts AFTER INSERT OR UPDATE OR DELETE ON payflow.reminder_drafts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_reminder_approvals AFTER INSERT OR UPDATE OR DELETE ON payflow.reminder_approvals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_collection_follow_ups AFTER INSERT OR UPDATE OR DELETE ON payflow.collection_follow_ups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_reminder_deliveries AFTER INSERT OR UPDATE OR DELETE ON payflow.reminder_deliveries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_action_cash_plans AFTER INSERT OR UPDATE OR DELETE ON payflow.action_cash_plans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_payments AFTER INSERT OR DELETE ON payflow.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER action_refresh_payment_actions AFTER INSERT OR DELETE ON payflow.payment_actions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.queue_action_refresh();
