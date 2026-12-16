CREATE TABLE "crm_deal_pipelines" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id") ON DELETE CASCADE,
  "id" varchar(36) NOT NULL,
  "name" varchar(80) NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "stages" jsonb NOT NULL,
  PRIMARY KEY ("workspace_id", "id")
);
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "pipeline_id" varchar(36) DEFAULT 'default' NOT NULL;
--> statement-breakpoint
ALTER TABLE "deal_stage_events" ADD COLUMN "from_label" varchar(160), ADD COLUMN "to_label" varchar(160);
