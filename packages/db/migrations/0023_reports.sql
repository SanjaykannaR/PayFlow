CREATE TABLE "payflow"."report_configurations" (
	"organization_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(80) NOT NULL,
	"kind" text NOT NULL,
	"filters" jsonb NOT NULL,
	"next_at" timestamp with time zone,
	"generated_at" timestamp with time zone,
	"summary" jsonb,
	CONSTRAINT "report_configurations_organization_id_actor_id_id_pk" PRIMARY KEY("organization_id","actor_id","id"),
	CONSTRAINT "report_config_name" UNIQUE("organization_id","actor_id","name")
);
--> statement-breakpoint
ALTER TABLE "payflow"."report_configurations" ADD CONSTRAINT "report_configurations_organization_id_actor_id_member_organizationId_userId_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "payflow"."member"("organizationId","userId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_config_due" ON "payflow"."report_configurations" USING btree ("next_at") WHERE "payflow"."report_configurations"."next_at" is not null;