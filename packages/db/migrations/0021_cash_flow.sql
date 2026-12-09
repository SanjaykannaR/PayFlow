CREATE TABLE "payflow"."cash_commands" (
	"organization_id" uuid NOT NULL,
	"key" uuid NOT NULL,
	"hash" varchar(64) NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "cash_commands_organization_id_key_pk" PRIMARY KEY("organization_id","key")
);
--> statement-breakpoint
CREATE TABLE "payflow"."cash_entries" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(120) NOT NULL,
	"category" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"due_on" date NOT NULL,
	"frequency" text NOT NULL,
	"ends_on" date,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_entries_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "cash_entry_category_check" CHECK ("payflow"."cash_entries"."category" in ('salary','rent','supplier','utilities','software','tax','loan','other','income')),
	CONSTRAINT "cash_entry_schedule_check" CHECK ("payflow"."cash_entries"."frequency" in ('once','weekly','monthly','quarterly','yearly')
    and ("payflow"."cash_entries"."ends_on" is null or ("payflow"."cash_entries"."frequency"<>'once' and "payflow"."cash_entries"."ends_on">="payflow"."cash_entries"."due_on"))
    and "payflow"."cash_entries"."amount_paise">0 and "payflow"."cash_entries"."version">0 and ("payflow"."cash_entries"."category"<>'income' or "payflow"."cash_entries"."frequency"='once'))
);
--> statement-breakpoint
CREATE TABLE "payflow"."cash_invoice_dates" (
	"organization_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"expected_on" date NOT NULL,
	"actor_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_invoice_dates_organization_id_invoice_id_pk" PRIMARY KEY("organization_id","invoice_id")
);
--> statement-breakpoint
CREATE TABLE "payflow"."cash_occurrences" (
	"organization_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"state" text NOT NULL,
	"settled_on" date,
	"amount_paise" bigint NOT NULL,
	"category" text NOT NULL,
	"name" varchar(120) NOT NULL,
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_occurrences_organization_id_entry_id_due_on_pk" PRIMARY KEY("organization_id","entry_id","due_on"),
	CONSTRAINT "cash_occurrence_state_check" CHECK ("payflow"."cash_occurrences"."state" in ('settled','cancelled')
    and ("payflow"."cash_occurrences"."state"='settled')=("payflow"."cash_occurrences"."settled_on" is not null) and "payflow"."cash_occurrences"."amount_paise">0)
);
--> statement-breakpoint
CREATE TABLE "payflow"."cash_settings" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"opening_paise" numeric(30, 0),
	"baseline_net_paise" numeric(30, 0),
	"confirmed_at" timestamp with time zone,
	"assumptions" jsonb,
	CONSTRAINT "cash_confirmation_complete" CHECK (("payflow"."cash_settings"."opening_paise" is null)=("payflow"."cash_settings"."confirmed_at" is null)
    and ("payflow"."cash_settings"."baseline_net_paise" is null)=("payflow"."cash_settings"."confirmed_at" is null) and "payflow"."cash_settings"."version">0)
);
--> statement-breakpoint
CREATE TABLE "payflow"."cash_snapshots" (
	"organization_id" uuid NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" text NOT NULL,
	"as_of" date NOT NULL,
	"days" integer NOT NULL,
	"report" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_snapshots_organization_id_id_pk" PRIMARY KEY("organization_id","id"),
	CONSTRAINT "cash_snapshot_horizon_check" CHECK ("payflow"."cash_snapshots"."days" in (7,30,60,90))
);
--> statement-breakpoint
ALTER TABLE "payflow"."cash_commands" ADD CONSTRAINT "cash_commands_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."cash_entries" ADD CONSTRAINT "cash_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."cash_invoice_dates" ADD CONSTRAINT "cash_invoice_date_tenant_fk" FOREIGN KEY ("organization_id","invoice_id") REFERENCES "payflow"."invoices"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."cash_occurrences" ADD CONSTRAINT "cash_occurrence_entry_tenant_fk" FOREIGN KEY ("organization_id","entry_id") REFERENCES "payflow"."cash_entries"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."cash_settings" ADD CONSTRAINT "cash_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."cash_snapshots" ADD CONSTRAINT "cash_snapshots_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_entry_due_idx" ON "payflow"."cash_entries" USING btree ("organization_id","due_on");--> statement-breakpoint
CREATE INDEX "cash_settlement_idx" ON "payflow"."cash_occurrences" USING btree ("organization_id","settled_on") WHERE "payflow"."cash_occurrences"."state"='settled';--> statement-breakpoint
CREATE INDEX "cash_snapshot_history_idx" ON "payflow"."cash_snapshots" USING btree ("organization_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);