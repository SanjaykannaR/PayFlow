CREATE TABLE "payflow"."risk_assessments" (
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"calculated_on" date NOT NULL,
	"calculated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"version" varchar(48) NOT NULL,
	"threshold_revision" integer NOT NULL,
	"medium_from" integer NOT NULL,
	"high_from" integer NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"score" integer,
	"category" text NOT NULL,
	"outstanding_paise" bigint NOT NULL,
	"result" jsonb NOT NULL,
	"invoice_results" jsonb NOT NULL,
	"behavior" jsonb NOT NULL,
	CONSTRAINT "risk_assessments_organization_id_customer_id_id_pk" PRIMARY KEY("organization_id","customer_id","id"),
	CONSTRAINT "risk_assessment_score_check" CHECK (("payflow"."risk_assessments"."category" = 'insufficient' and "payflow"."risk_assessments"."score" is null)
    or ("payflow"."risk_assessments"."category" in ('low','medium','high') and "payflow"."risk_assessments"."score" is not null and "payflow"."risk_assessments"."score" between 0 and 100))
);
--> statement-breakpoint
CREATE TABLE "payflow"."risk_schedules" (
	"organization_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"due_at" timestamp with time zone,
	"latest_assessment_id" uuid,
	CONSTRAINT "risk_schedules_organization_id_customer_id_pk" PRIMARY KEY("organization_id","customer_id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."risk_thresholds" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"medium_from" integer NOT NULL,
	"high_from" integer NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "risk_threshold_range_check" CHECK ("payflow"."risk_thresholds"."medium_from" >= 1 and "payflow"."risk_thresholds"."medium_from" < "payflow"."risk_thresholds"."high_from" and "payflow"."risk_thresholds"."high_from" <= 100)
);
--> statement-breakpoint
ALTER TABLE "payflow"."risk_assessments" ADD CONSTRAINT "risk_assessment_customer_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."risk_schedules" ADD CONSTRAINT "risk_schedule_customer_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."risk_schedules" ADD CONSTRAINT "risk_schedule_snapshot_tenant_fk" FOREIGN KEY ("organization_id","customer_id","latest_assessment_id") REFERENCES "payflow"."risk_assessments"("organization_id","customer_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."risk_thresholds" ADD CONSTRAINT "risk_thresholds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "risk_assessment_timeline_idx" ON "payflow"."risk_assessments" USING btree ("organization_id","customer_id","calculated_at","id");--> statement-breakpoint
CREATE INDEX "risk_assessment_date_idx" ON "payflow"."risk_assessments" USING btree ("organization_id","customer_id","calculated_on","calculated_at");--> statement-breakpoint
CREATE INDEX "risk_schedule_due_idx" ON "payflow"."risk_schedules" USING btree ("due_at","organization_id","customer_id");
--> statement-breakpoint
CREATE FUNCTION payflow.enqueue_risk_assessment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
  customer uuid;
BEGIN
  IF TG_TABLE_NAME = 'customers' THEN
    tenant := NEW.organization_id;
    customer := NEW.id;
  ELSIF TG_TABLE_NAME = 'disputes' THEN
    tenant := NEW.organization_id;
    SELECT customer_id INTO customer FROM payflow.invoices
      WHERE organization_id = tenant AND id = NEW.invoice_id;
  ELSE
    IF TG_TABLE_NAME = 'invoices' THEN
      IF NEW.status = 'draft' THEN
        RETURN NEW;
      END IF;
    END IF;
    tenant := NEW.organization_id;
    customer := NEW.customer_id;
  END IF;

  INSERT INTO payflow.risk_schedules (organization_id,customer_id,due_at)
    VALUES (tenant,customer,clock_timestamp())
  ON CONFLICT (organization_id,customer_id) DO UPDATE
    SET due_at=least(payflow.risk_schedules.due_at, excluded.due_at);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enqueue_customer_risk AFTER INSERT OR UPDATE OF archived_at ON payflow.customers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.enqueue_risk_assessment();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enqueue_invoice_risk AFTER INSERT OR UPDATE OF status,balance_paise,due_date ON payflow.invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.enqueue_risk_assessment();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enqueue_payment_risk AFTER INSERT ON payflow.payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.enqueue_risk_assessment();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enqueue_promise_risk AFTER INSERT OR UPDATE OF status,due_date,resolved_on ON payflow.payment_promises
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.enqueue_risk_assessment();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enqueue_dispute_risk AFTER INSERT OR UPDATE OF status ON payflow.disputes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION payflow.enqueue_risk_assessment();
--> statement-breakpoint
INSERT INTO payflow.risk_schedules (organization_id,customer_id,due_at)
  SELECT organization_id,id,clock_timestamp() FROM payflow.customers WHERE archived_at IS NULL
  ON CONFLICT DO NOTHING;
