CREATE TABLE "payflow"."organization_preferences" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"preferences" jsonb DEFAULT '{"defaultPaymentTermsDays":30,"defaultGstMode":"none","collectionLanguage":"en","aiEnabled":true,"requireApproval":true}'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payflow"."organization_preferences" ADD CONSTRAINT "organization_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;