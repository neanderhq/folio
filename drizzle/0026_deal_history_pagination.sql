-- The source deal stays on each event for display and audit. Only the history
-- lookup key moves when a deal (possibly an earlier survivor) is retired.
-- Take the deals lock before the event table lock, matching a stage write or merge.
LOCK TABLE deals IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
ALTER TABLE "deal_stage_events" ADD COLUMN "history_target_id" integer;
--> statement-breakpoint
WITH RECURSIVE lineage(workspace_id, deal_id, target_id) AS (
  SELECT workspace_id, id, id FROM deals WHERE merged_into_id IS NULL
  UNION ALL
  SELECT child.workspace_id, child.id, parent.target_id
  FROM lineage parent JOIN deals child
    ON child.workspace_id = parent.workspace_id AND child.merged_into_id = parent.deal_id
)
UPDATE deal_stage_events event SET history_target_id = lineage.target_id
FROM lineage
WHERE event.workspace_id = lineage.workspace_id AND event.deal_id = lineage.deal_id
  AND lineage.deal_id <> lineage.target_id;
--> statement-breakpoint
CREATE INDEX "deal_stage_events_history_page_idx" ON "deal_stage_events"
  ("workspace_id", COALESCE("history_target_id", "deal_id"), "changed_at", "id");
--> statement-breakpoint
CREATE INDEX "deal_stage_events_page_idx" ON "deal_stage_events" ("workspace_id", "deal_id", "changed_at", "id");
--> statement-breakpoint
DROP INDEX "deal_stage_events_workspace_idx";
--> statement-breakpoint
CREATE FUNCTION move_merged_deal_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE deal_stage_events SET history_target_id = NEW.merged_into_id
  WHERE workspace_id = NEW.workspace_id AND COALESCE(history_target_id, deal_id) = NEW.id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Fires inside the existing workspace-locked merge transaction, including
-- when an older app revision is still serving requests during deployment.
CREATE TRIGGER move_merged_deal_history
AFTER UPDATE OF merged_into_id ON deals FOR EACH ROW
WHEN (OLD.merged_into_id IS NULL AND NEW.merged_into_id IS NOT NULL)
EXECUTE FUNCTION move_merged_deal_history();
