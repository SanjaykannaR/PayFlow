CREATE TABLE "payflow"."bank_imports" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source" varchar(80) NOT NULL,
	"file_hash" varchar(64) NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_imports_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "bank_import_file_unique" UNIQUE("organization_id","source","file_hash")
);
--> statement-breakpoint
CREATE TABLE "payflow"."bank_transactions" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"source" varchar(80) NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"posted_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reference" varchar(160),
	"description" varchar(600) NOT NULL,
	"status" text DEFAULT 'unmatched' NOT NULL,
	"duplicate_of" uuid,
	"payment_id" uuid,
	"created_payment" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bank_transactions_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "bank_transaction_import_row_unique" UNIQUE("organization_id","import_id","row_number"),
	CONSTRAINT "bank_transaction_amount_check" CHECK ("payflow"."bank_transactions"."amount_paise" <> 0),
	CONSTRAINT "bank_transaction_state_check" CHECK ((
    ("payflow"."bank_transactions"."status" = 'matched' and "payflow"."bank_transactions"."payment_id" is not null and "payflow"."bank_transactions"."duplicate_of" is null and "payflow"."bank_transactions"."amount_paise" > 0)
    or ("payflow"."bank_transactions"."status" = 'duplicate' and "payflow"."bank_transactions"."duplicate_of" is not null and "payflow"."bank_transactions"."payment_id" is null and not "payflow"."bank_transactions"."created_payment")
    or ("payflow"."bank_transactions"."status" in ('unmatched','excluded') and "payflow"."bank_transactions"."duplicate_of" is null and "payflow"."bank_transactions"."payment_id" is null and not "payflow"."bank_transactions"."created_payment")
  ))
);
--> statement-breakpoint
CREATE TABLE "payflow"."reconciliation_events" (
	"organization_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"actor_id" text NOT NULL,
	"kind" text NOT NULL,
	"suggestion_id" varchar(64),
	"payment_id" uuid,
	"note" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reconciliation_events_organization_id_transaction_id_sequence_pk" PRIMARY KEY("organization_id","transaction_id","sequence"),
	CONSTRAINT "reconciliation_event_key_unique" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "reconciliation_event_kind_check" CHECK ("payflow"."reconciliation_events"."kind" in ('matched','unmatched','rejected','excluded','restored','note'))
);
--> statement-breakpoint
ALTER TABLE "payflow"."bank_imports" ADD CONSTRAINT "bank_imports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."bank_transactions" ADD CONSTRAINT "bank_transaction_import_tenant_fk" FOREIGN KEY ("organization_id","import_id") REFERENCES "payflow"."bank_imports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."bank_transactions" ADD CONSTRAINT "bank_transaction_duplicate_tenant_fk" FOREIGN KEY ("organization_id","duplicate_of") REFERENCES "payflow"."bank_transactions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."bank_transactions" ADD CONSTRAINT "bank_transaction_payment_tenant_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "payflow"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."reconciliation_events" ADD CONSTRAINT "reconciliation_event_bank_tenant_fk" FOREIGN KEY ("organization_id","transaction_id") REFERENCES "payflow"."bank_transactions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."reconciliation_events" ADD CONSTRAINT "reconciliation_event_payment_tenant_fk" FOREIGN KEY ("organization_id","payment_id") REFERENCES "payflow"."payments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_transaction_canonical_unique" ON "payflow"."bank_transactions" USING btree ("organization_id","source","fingerprint") WHERE "payflow"."bank_transactions"."duplicate_of" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_transaction_payment_unique" ON "payflow"."bank_transactions" USING btree ("organization_id","payment_id");--> statement-breakpoint
CREATE INDEX "bank_transaction_status_idx" ON "payflow"."bank_transactions" USING btree ("organization_id","status","id");