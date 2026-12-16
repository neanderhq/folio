CREATE TABLE "crm_stage_batch_receipts" (
  "workspace_id" uuid NOT NULL REFERENCES "crm_workspaces"("id") ON DELETE CASCADE,
  "actor_id" uuid NOT NULL REFERENCES "crm_users"("id") ON DELETE CASCADE,
  "batch_id" uuid NOT NULL,
  "fingerprint" text NOT NULL,
  "receipt" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("workspace_id", "actor_id", "batch_id")
);
--> statement-breakpoint
CREATE INDEX "crm_stage_batch_receipts_latest_idx"
  ON "crm_stage_batch_receipts" ("workspace_id", "actor_id", "created_at");
