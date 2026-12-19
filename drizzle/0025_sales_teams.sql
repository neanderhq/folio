CREATE TABLE "crm_sales_teams" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id") ON DELETE CASCADE,
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" varchar(80) NOT NULL,
  "member_ids" uuid[] NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  PRIMARY KEY ("workspace_id", "id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crm_sales_teams_name_idx" ON "crm_sales_teams" ("workspace_id", "name");
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "team_id" uuid;
--> statement-breakpoint
ALTER TABLE "deals" ADD CONSTRAINT "deals_workspace_team_fk"
  FOREIGN KEY ("workspace_id", "team_id") REFERENCES "crm_sales_teams" ("workspace_id", "id");
--> statement-breakpoint
CREATE INDEX "deals_team_idx" ON "deals" ("workspace_id", "team_id");
