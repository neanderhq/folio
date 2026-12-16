CREATE TABLE "crm_deal_stage_requirements" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces"("id") ON DELETE CASCADE,
  "stage" varchar(20) NOT NULL,
  "field_keys" jsonb NOT NULL,
  PRIMARY KEY ("workspace_id", "stage")
);
