CREATE INDEX "deals_merge_target_idx" ON "deals" ("workspace_id", "merged_into_id") WHERE "merged_into_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "deal_stage_events_page_idx" ON "deal_stage_events" ("workspace_id", "deal_id", "changed_at", "id");
--> statement-breakpoint
DROP INDEX "deal_stage_events_workspace_idx";
