CREATE TABLE "crm_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"inviter_id" uuid NOT NULL,
	"email" varchar(254) NOT NULL,
	"role" varchar(10) NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_by" uuid,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"delivery" varchar(20) DEFAULT 'pending' NOT NULL,
	"message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_invitations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "crm_users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "crm_sessions" ADD COLUMN "auth_time" integer;--> statement-breakpoint
ALTER TABLE "crm_users" ADD COLUMN "provider_uid" varchar(128);--> statement-breakpoint
ALTER TABLE "crm_invitations" ADD CONSTRAINT "crm_invitations_workspace_id_crm_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."crm_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_invitations" ADD CONSTRAINT "crm_invitations_inviter_id_crm_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."crm_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_invitations" ADD CONSTRAINT "crm_invitations_accepted_by_crm_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."crm_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_users" ADD CONSTRAINT "crm_users_provider_uid_unique" UNIQUE("provider_uid");--> statement-breakpoint
DELETE FROM crm_sessions WHERE auth_time IS NULL;
--> statement-breakpoint
ALTER TABLE crm_invitations ADD CONSTRAINT crm_invitations_role_check CHECK(role IN ('Admin','Member','Viewer'));
