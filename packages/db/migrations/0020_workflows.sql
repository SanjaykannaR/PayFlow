CREATE TABLE "payflow"."workflow_executions" (
	"organization_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"actor_id" text NOT NULL,
	"occurrence" text NOT NULL,
	"resource_id" uuid,
	"invoice_id" uuid,
	"customer_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"cursor" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"matched" boolean,
	"available_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"deadline" timestamp with time zone DEFAULT clock_timestamp() + interval '38 days' NOT NULL,
	"collection_run_id" uuid,
	"approval_request_id" uuid,
	"log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "workflow_executions_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "workflow_occurrence_unique" UNIQUE("organization_id","workflow_id","occurrence"),
	CONSTRAINT "workflow_execution_state_check" CHECK ("payflow"."workflow_executions"."status" in ('queued','running','waiting_approval','succeeded','skipped','failed','cancelled')
    and "payflow"."workflow_executions"."cursor" between 0 and 16 and "payflow"."workflow_executions"."attempts" between 0 and 3)
);
--> statement-breakpoint
CREATE TABLE "payflow"."workflow_versions" (
	"organization_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"actor_id" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_versions_organization_id_workflow_id_version_pk" PRIMARY KEY("organization_id","workflow_id","version")
);
--> statement-breakpoint
CREATE TABLE "payflow"."workflows" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"name" varchar(120) NOT NULL,
	"trigger" text NOT NULL,
	"actor_id" text NOT NULL,
	"active_since" timestamp with time zone,
	"next_at" timestamp with time zone,
	"scanned_on" date,
	"creation_key" uuid NOT NULL,
	"creation_hash" varchar(64) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflows_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "workflow_create_key_unique" UNIQUE("organization_id","creation_key")
);
--> statement-breakpoint
ALTER TABLE "payflow"."action_tasks" DROP CONSTRAINT "action_task_category_check";--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "workflow_tone" text;--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD COLUMN "category" text DEFAULT 'standard' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."workflow_executions" ADD CONSTRAINT "workflow_execution_version_tenant_fk" FOREIGN KEY ("organization_id","workflow_id","version") REFERENCES "payflow"."workflow_versions"("organization_id","workflow_id","version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."workflow_executions" ADD CONSTRAINT "workflow_execution_collection_tenant_fk" FOREIGN KEY ("organization_id","collection_run_id") REFERENCES "payflow"."collection_runs"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."workflow_executions" ADD CONSTRAINT "workflow_execution_approval_tenant_fk" FOREIGN KEY ("organization_id","approval_request_id") REFERENCES "payflow"."approval_requests"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."workflow_versions" ADD CONSTRAINT "workflow_version_tenant_fk" FOREIGN KEY ("organization_id","workflow_id") REFERENCES "payflow"."workflows"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."workflows" ADD CONSTRAINT "workflows_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_history_idx" ON "payflow"."workflow_executions" USING btree ("organization_id","workflow_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workflow_execution_due_idx" ON "payflow"."workflow_executions" USING btree ("available_at") WHERE "payflow"."workflow_executions"."status" in ('queued','running','waiting_approval');--> statement-breakpoint
CREATE INDEX "workflow_active_trigger_idx" ON "payflow"."workflows" USING btree ("organization_id","trigger") WHERE "payflow"."workflows"."active_since" is not null;--> statement-breakpoint
CREATE INDEX "workflow_schedule_idx" ON "payflow"."workflows" USING btree ("next_at") WHERE "payflow"."workflows"."next_at" is not null;--> statement-breakpoint
ALTER TABLE "payflow"."action_tasks" ADD CONSTRAINT "action_task_category_check" CHECK ("payflow"."action_tasks"."category" in ('overdue_invoice','high_risk','upcoming_deadline','pending_approval',
    'unmatched_bank','broken_promise','unresolved_dispute','cash_shortage','failed_automation','workflow_task'));--> statement-breakpoint
ALTER TABLE "payflow"."customers" ADD CONSTRAINT "customer_workflow_category_check" CHECK ("payflow"."customers"."category" in ('standard','priority','strategic'));
--> statement-breakpoint
CREATE FUNCTION payflow.admit_workflow_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  event_kind text;
  resource uuid;
  invoice uuid;
  customer uuid;
  prior_score integer;
  next_score integer;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'invoices' THEN
      event_kind := 'invoice_created';
      resource := NEW.id; invoice := NEW.id; customer := NEW.customer_id;
    WHEN 'disputes' THEN
      event_kind := 'dispute_created';
      resource := NEW.id; invoice := NEW.invoice_id;
      SELECT i.customer_id INTO customer FROM payflow.invoices i
        WHERE i.organization_id=NEW.organization_id AND i.id=invoice;
    WHEN 'payments' THEN
      INSERT INTO payflow.workflow_executions
        (organization_id,workflow_id,version,actor_id,occurrence,resource_id,invoice_id,customer_id)
      SELECT w.organization_id,w.id,w.version,w.actor_id,
        'payment_received:' || NEW.id || ':' || coalesce(a.invoice_id::text,'credit'),NEW.id,a.invoice_id,NEW.customer_id
      FROM payflow.workflows w
      LEFT JOIN LATERAL (
        SELECT DISTINCT p.invoice_id FROM payflow.payment_allocations p
        WHERE p.organization_id=NEW.organization_id AND p.payment_id=NEW.id
      ) a ON true
      WHERE w.organization_id=NEW.organization_id AND w.trigger='payment_received' AND w.active_since IS NOT NULL
      ON CONFLICT (organization_id,workflow_id,occurrence) DO NOTHING;
      RETURN NULL;
    WHEN 'risk_schedules' THEN
      IF NEW.latest_assessment_id IS NULL OR NEW.latest_assessment_id IS NOT DISTINCT FROM OLD.latest_assessment_id THEN
        RETURN NULL;
      END IF;
      SELECT r.score INTO prior_score FROM payflow.risk_assessments r
        WHERE r.organization_id=NEW.organization_id AND r.customer_id=NEW.customer_id AND r.id=OLD.latest_assessment_id;
      SELECT r.score INTO next_score FROM payflow.risk_assessments r
        WHERE r.organization_id=NEW.organization_id AND r.customer_id=NEW.customer_id AND r.id=NEW.latest_assessment_id;
      IF prior_score IS NOT DISTINCT FROM next_score THEN RETURN NULL; END IF;
      event_kind := 'risk_changed';
      resource := NEW.latest_assessment_id; customer := NEW.customer_id;
  END CASE;
  INSERT INTO payflow.workflow_executions
    (organization_id,workflow_id,version,actor_id,occurrence,resource_id,invoice_id,customer_id)
  SELECT w.organization_id,w.id,w.version,w.actor_id,event_kind || ':' || resource,resource,invoice,customer
    FROM payflow.workflows w
    WHERE w.organization_id=NEW.organization_id AND w.trigger=event_kind AND w.active_since IS NOT NULL
  ON CONFLICT (organization_id,workflow_id,occurrence) DO NOTHING;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_invoice_created AFTER INSERT ON payflow.invoices
  FOR EACH ROW EXECUTE FUNCTION payflow.admit_workflow_event();
--> statement-breakpoint
CREATE TRIGGER workflow_dispute_created AFTER INSERT ON payflow.disputes
  FOR EACH ROW EXECUTE FUNCTION payflow.admit_workflow_event();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER workflow_payment_received AFTER INSERT ON payflow.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.admit_workflow_event();
--> statement-breakpoint
CREATE TRIGGER workflow_risk_changed AFTER UPDATE OF latest_assessment_id ON payflow.risk_schedules
  FOR EACH ROW EXECUTE FUNCTION payflow.admit_workflow_event();
