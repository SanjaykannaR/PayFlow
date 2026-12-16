ALTER TABLE "payflow"."audit_events" ADD COLUMN "actor_type" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "category" text DEFAULT 'financial' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "resource_type" text DEFAULT 'record' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "status" text DEFAULT 'succeeded' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "previous_value" jsonb;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "updated_value" jsonb;--> statement-breakpoint
ALTER TABLE "payflow"."audit_events" ADD COLUMN "request_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "payflow"."audit_events" SET
  actor_type = CASE WHEN action LIKE 'ai.%' OR action LIKE 'collections.%' OR action LIKE 'analytics.insights.%' OR action LIKE 'risk.explanation.%' THEN 'ai_agent'
                    WHEN actor_id IN ('system','scheduler','worker') THEN 'system' ELSE 'user' END,
  category = CASE WHEN action LIKE 'team.%' THEN 'team' WHEN action LIKE 'customer.%' THEN 'customer'
    WHEN action LIKE 'invoice.%' THEN 'invoice' WHEN action LIKE 'payment.%' THEN 'payment'
    WHEN action LIKE 'reconciliation.%' THEN 'reconciliation' WHEN action LIKE 'risk.%' THEN 'risk'
    WHEN action LIKE 'ai.%' OR action LIKE 'collections.%' OR action LIKE 'analytics.insights.%' THEN 'ai_agent'
    WHEN action LIKE 'approval.%' THEN 'approval' WHEN action LIKE 'workflow.%' THEN 'workflow'
    WHEN action LIKE 'dispute.%' THEN 'dispute' WHEN action LIKE 'organization.%' OR action LIKE 'cash.%' THEN 'settings'
    WHEN action LIKE 'auth.%' OR action LIKE 'security.%' THEN 'authentication' ELSE 'financial' END,
  resource_type = split_part(action,'.',1),
  status = CASE WHEN action LIKE '%failed' OR action LIKE '%failure' OR action LIKE '%rejected' THEN 'failed'
                WHEN action LIKE '%denied' THEN 'denied' ELSE 'succeeded' END,
  previous_value = CASE WHEN metadata ? 'previous' THEN jsonb_build_object('value',metadata->'previous')
                        WHEN metadata ? 'previousRole' THEN jsonb_build_object('role',metadata->'previousRole') ELSE NULL END,
  updated_value = CASE WHEN metadata ? 'updated' THEN jsonb_build_object('value',metadata->'updated')
                       WHEN metadata ? 'role' OR metadata ? 'suspended' THEN metadata - 'previousRole' ELSE NULL END;--> statement-breakpoint
CREATE INDEX "audit_org_date_id_idx" ON "payflow"."audit_events" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX "audit_org_category_date_idx" ON "payflow"."audit_events" USING btree ("organization_id","category","created_at");--> statement-breakpoint
CREATE INDEX "audit_org_actor_date_idx" ON "payflow"."audit_events" USING btree ("organization_id","actor_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_org_status_date_idx" ON "payflow"."audit_events" USING btree ("organization_id","status","created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION payflow.protect_audit_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('payflow.audit_retention', true) = 'on' OR current_user = pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='payflow.audit_events'::regclass)) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON payflow.audit_events
FOR EACH ROW EXECUTE FUNCTION payflow.protect_audit_events();--> statement-breakpoint
CREATE OR REPLACE FUNCTION payflow.classify_audit_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action LIKE 'team.%' THEN NEW.category := 'team';
  ELSIF NEW.action LIKE 'customer.%' THEN NEW.category := 'customer';
  ELSIF NEW.action LIKE 'invoice.%' THEN NEW.category := 'invoice';
  ELSIF NEW.action LIKE 'payment.%' THEN NEW.category := 'payment';
  ELSIF NEW.action LIKE 'reconciliation.%' THEN NEW.category := 'reconciliation';
  ELSIF NEW.action LIKE 'risk.%' THEN NEW.category := 'risk';
  ELSIF NEW.action LIKE 'approval.%' THEN NEW.category := 'approval';
  ELSIF NEW.action LIKE 'workflow.%' THEN NEW.category := 'workflow';
  ELSIF NEW.action LIKE 'dispute.%' THEN NEW.category := 'dispute';
  ELSIF NEW.action LIKE 'organization.%' OR NEW.action LIKE 'cash.%' THEN NEW.category := 'settings';
  ELSIF NEW.action LIKE 'auth.%' OR NEW.action LIKE 'security.%' THEN NEW.category := 'authentication';
  ELSIF NEW.action LIKE 'ai.%' OR NEW.action LIKE 'collections.%' OR NEW.action LIKE 'analytics.insights.%' THEN NEW.category := 'ai_agent'; END IF;
  IF NEW.action LIKE 'ai.%' OR NEW.action LIKE 'collections.%' OR NEW.action LIKE 'analytics.insights.%' THEN NEW.actor_type := 'ai_agent'; END IF;
  IF NEW.actor_id IN ('system','scheduler','worker') THEN NEW.actor_type := 'system'; END IF;
  IF NEW.status NOT IN ('succeeded','failed','denied','pending') THEN RAISE EXCEPTION 'invalid audit status' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER audit_events_classify BEFORE INSERT ON payflow.audit_events FOR EACH ROW EXECUTE FUNCTION payflow.classify_audit_event();
