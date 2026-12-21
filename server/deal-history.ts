import { sql } from 'drizzle-orm';
import type { dealStageEvents } from './schema';

export const DEAL_HISTORY_PAGE_SIZE = 50;
export type DealHistoryCursor = { changedAt: string; id: number };
type HistoryFields = Omit<typeof dealStageEvents.$inferSelect, 'changedAt' | 'historyTargetId'>;
export type DealHistoryRow = HistoryFields & { cursorTime: string };
export type DealHistoryEvent = HistoryFields & { changedAt: string };

export function dealHistoryPageQuery(workspaceId: string, targetId: number, cursor: DealHistoryCursor | null) {
  return sql`
    SELECT id, workspace_id AS "workspaceId", deal_id AS "dealId",
           from_stage AS "fromStage", to_stage AS "toStage",
           from_label AS "fromLabel", to_label AS "toLabel", lost_reason AS "lostReason",
           to_char(changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
    FROM deal_stage_events
    WHERE workspace_id = ${workspaceId} AND COALESCE(history_target_id, deal_id) = ${targetId}
    ${cursor ? sql`AND (changed_at, id) > (${cursor.changedAt}::timestamptz, ${cursor.id}::integer)` : sql.empty()}
    ORDER BY changed_at, id
    LIMIT ${DEAL_HISTORY_PAGE_SIZE + 1}
  `;
}
