ALTER TABLE "payflow"."collection_runs" ADD COLUMN "idempotency_key" uuid;--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payflow"."collection_runs" ADD CONSTRAINT "collection_run_org_idempotency_unique" UNIQUE("organization_id","idempotency_key");