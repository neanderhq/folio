CREATE TABLE "crm_deal_stage_batches" (
  "id" serial PRIMARY KEY NOT NULL,
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces" ("id") ON DELETE CASCADE,
  "actor_id" uuid NOT NULL REFERENCES "crm_users" ("id") ON DELETE CASCADE,
  "batch_id" uuid NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "receipt" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crm_deal_stage_batch_unique" ON "crm_deal_stage_batches" ("workspace_id", "actor_id", "batch_id");
--> statement-breakpoint
CREATE INDEX "crm_deal_stage_batch_latest" ON "crm_deal_stage_batches" ("workspace_id", "actor_id", "id");
