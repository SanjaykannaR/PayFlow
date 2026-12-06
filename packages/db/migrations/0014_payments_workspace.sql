CREATE TABLE "payflow"."payment_actions" (
	"organization_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"kind" text NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"reason" varchar(500),
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_actions_organization_id_kind_idempotency_key_pk" PRIMARY KEY("organization_id","kind","idempotency_key"),
	CONSTRAINT "payment_action_check" CHECK (("payflow"."payment_actions"."kind" = 'allocate' and "payflow"."payment_actions"."reason" is null)
    or ("payflow"."payment_actions"."kind" = 'reverse' and length(trim("payflow"."payment_actions"."reason")) > 0 and "payflow"."payment_actions"."reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "payflow"."payment_evidence" (
	"organization_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"media_type" text NOT NULL,
	"size" integer NOT NULL,
	"source_hash" varchar(64) NOT NULL,
	"content" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_evidence_organization_id_payment_id_id_pk" PRIMARY KEY("organization_id","payment_id","id"),
	CONSTRAINT "payment_evidence_content_unique" UNIQUE("organization_id","payment_id","source_hash"),
	CONSTRAINT "payment_evidence_size_check" CHECK ("payflow"."payment_evidence"."size" between 1 and 2097152 and octet_length("payflow"."payment_evidence"."content") = "payflow"."payment_evidence"."size")
);
--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" DROP CONSTRAINT "payment_allocations_organization_id_payment_id_invoice_id_pk";--> statement-breakpoint
ALTER TABLE "payflow"."invoices" ADD COLUMN "payment_settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" ADD COLUMN "effective_on" date;--> statement-breakpoint
ALTER TABLE "payflow"."payment_allocations" ADD CONSTRAINT "payment_allocations_organization_id_payment_id_invoice_id_id_pk" PRIMARY KEY("organization_id","payment_id","invoice_id","id");--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD COLUMN "customer_id" uuid;--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD COLUMN "method" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD COLUMN "transaction_reference" varchar(160);--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD COLUMN "recorded_by" text;--> statement-breakpoint
ALTER TABLE "payflow"."payment_actions" ADD CONSTRAINT "payment_action_tenant_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "payflow"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."payment_evidence" ADD CONSTRAINT "payment_evidence_tenant_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "payflow"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_one_reversal" ON "payflow"."payment_actions" USING btree ("organization_id","payment_id") WHERE "payflow"."payment_actions"."kind" = 'reverse';--> statement-breakpoint
UPDATE payflow.payments p SET customer_id = (
  SELECT DISTINCT i.customer_id FROM payflow.payment_allocations a
  JOIN payflow.invoices i ON i.organization_id=a.organization_id AND i.id=a.invoice_id
  WHERE a.organization_id=p.organization_id AND a.payment_id=p.id
), recorded_by = (
  SELECT e.actor_id FROM payflow.audit_events e WHERE e.organization_id=p.organization_id
    AND e.resource_id=p.id AND e.action='payment.recorded'
  ORDER BY e.created_at, e.id LIMIT 1
);
--> statement-breakpoint
ALTER TABLE payflow.payments ALTER COLUMN customer_id SET NOT NULL;
--> statement-breakpoint
UPDATE payflow.invoices i SET payment_settled_at=clock_timestamp()
WHERE i.status='issued' AND i.balance_paise=0 AND EXISTS (
  SELECT 1 FROM payflow.payment_allocations a WHERE a.organization_id=i.organization_id AND a.invoice_id=i.id
);
--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD CONSTRAINT "payment_customer_tenant_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "payflow"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_reference_unique" ON "payflow"."payments" USING btree ("organization_id","method",lower("transaction_reference"));--> statement-breakpoint
CREATE INDEX "payment_received_idx" ON "payflow"."payments" USING btree ("organization_id","received_on","id");--> statement-breakpoint
CREATE INDEX "payment_customer_idx" ON "payflow"."payments" USING btree ("organization_id","customer_id");--> statement-breakpoint
ALTER TABLE "payflow"."payments" ADD CONSTRAINT "payment_method_check" CHECK ("payflow"."payments"."method" in ('bank_transfer','upi','cash','cheque','gateway','other'));
--> statement-breakpoint
CREATE VIEW payflow.payment_allocation_ledger AS
SELECT a.*, coalesce(a.effective_on, p.received_on) AS applied_on,
  (r.created_at AT TIME ZONE 'UTC')::date AS reversed_on
FROM payflow.payment_allocations a
JOIN payflow.payments p ON p.organization_id=a.organization_id AND p.id=a.payment_id
LEFT JOIN payflow.payment_actions r ON r.organization_id=p.organization_id AND r.payment_id=p.id AND r.kind='reverse';
--> statement-breakpoint
CREATE VIEW payflow.payment_cash_events AS
SELECT organization_id,id,customer_id,method,received_on AS event_on,amount_paise,false AS reversal
FROM payflow.payments
UNION ALL
SELECT p.organization_id,p.id,p.customer_id,p.method,(r.created_at AT TIME ZONE 'UTC')::date,-p.amount_paise,true
FROM payflow.payment_actions r
JOIN payflow.payments p ON p.organization_id=r.organization_id AND p.id=r.payment_id
WHERE r.kind='reverse';
