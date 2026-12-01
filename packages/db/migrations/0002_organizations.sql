CREATE TABLE "payflow"."invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organizationId" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"inviterId" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payflow"."member" (
	"id" text PRIMARY KEY NOT NULL,
	"organizationId" uuid NOT NULL,
	"userId" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_organization_user_unique" UNIQUE("organizationId","userId")
);
--> statement-breakpoint
ALTER TABLE "payflow"."organizations" ADD COLUMN "logo" text;--> statement-breakpoint
ALTER TABLE "payflow"."organizations" ADD COLUMN "metadata" text;--> statement-breakpoint
ALTER TABLE "payflow"."session" ADD COLUMN "activeOrganizationId" text;--> statement-breakpoint
ALTER TABLE "payflow"."invitation" ADD CONSTRAINT "invitation_organizationId_organizations_id_fk" FOREIGN KEY ("organizationId") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."invitation" ADD CONSTRAINT "invitation_inviterId_user_id_fk" FOREIGN KEY ("inviterId") REFERENCES "payflow"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."member" ADD CONSTRAINT "member_organizationId_organizations_id_fk" FOREIGN KEY ("organizationId") REFERENCES "payflow"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payflow"."member" ADD CONSTRAINT "member_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "payflow"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invitation_organization_email_idx" ON "payflow"."invitation" USING btree ("organizationId","email");--> statement-breakpoint
CREATE INDEX "member_user_idx" ON "payflow"."member" USING btree ("userId");