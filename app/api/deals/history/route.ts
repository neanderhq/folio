import { NextResponse } from 'next/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { AccessError, workspaceAccess } from '../../../../server/auth';
import { getDb } from '../../../../server/db';
import { deals, dealStageEvents } from '../../../../server/schema';
import { dealTeamScope, visibleToRole } from '../../../../server/record-visibility';

const PAGE_SIZE = 50;
const MAX_MERGED_DEALS = 256;
const LINEAGE_LOOKAHEAD = MAX_MERGED_DEALS + 2; // Current deal and one overflow row.

type HistoryFields = Omit<typeof dealStageEvents.$inferSelect, 'changedAt'>;
type HistoryRow = HistoryFields & { cursorTime: string };
type HistoryEvent = HistoryFields & { changedAt: string };

function parseCursor(value: string | null) {
  if (value === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z),(\d{1,10})$/.exec(value);
  if (match) {
    const [, changedAt, rawId] = match;
    const millis = changedAt.slice(0, 23) + 'Z';
    const date = new Date(millis);
    const id = Number(rawId);
    if (changedAt.slice(0, 4) !== '0000' && Number.isFinite(date.getTime()) &&
        date.toISOString() === millis && id > 0 && id <= 2147483647) {
      return { changedAt, id };
    }
  }
  throw new AccessError('Invalid history cursor.', 400);
}

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { workspaceId, role, user } = await workspaceAccess(request);
    const params = new URL(request.url).searchParams;
    const dealId = Number(params.get('dealId'));
    if (!Number.isSafeInteger(dealId) || dealId < 1 || dealId > 2147483647) {
      throw new AccessError('Deal not found.', 404);
    }
    const cursor = parseCursor(params.get('cursor'));

    return await getDb().transaction(async tx => {
      const [deal] = await tx.select({ id: deals.id }).from(deals).where(and(
        eq(deals.id, dealId), eq(deals.workspaceId, workspaceId), isNull(deals.deletedAt),
        visibleToRole(deals, role), dealTeamScope(user.id),
      )).limit(1);
      if (!deal) throw new AccessError('Deal not found.', 404);

      const [firstEvent] = await tx.select({ fromStage: dealStageEvents.fromStage }).from(dealStageEvents)
        .where(and(eq(dealStageEvents.workspaceId, workspaceId), eq(dealStageEvents.dealId, dealId)))
        .orderBy(dealStageEvents.changedAt, dealStageEvents.id).limit(1);

      // Merge writes store the parent on the retired deal. Seek an exact range
      // in the merge index even when one unrelated parent dominates the table.
      // The inner limit bounds fan-out. The unsorted outer limit stops recursion.
      const { rows: lineage } = await tx.execute<{ id: number }>(sql`
        WITH RECURSIVE lineage(id) AS (
          SELECT ${dealId}::integer
          UNION
          SELECT child.id
          FROM lineage parent
          CROSS JOIN LATERAL (
            SELECT id FROM deals
            WHERE workspace_id = ${workspaceId}
              AND merged_into_id >= parent.id AND merged_into_id <= parent.id
            ORDER BY merged_into_id
            LIMIT ${LINEAGE_LOOKAHEAD}
          ) child
        )
        SELECT id FROM lineage LIMIT ${LINEAGE_LOOKAHEAD}
      `);
      const mergedHistoryUnavailable = lineage.length === LINEAGE_LOOKAHEAD;
      const dealIds = mergedHistoryUnavailable ? [dealId] : lineage.map(row => row.id);

      // An index seek per deal keeps the candidate set bounded before the global sort.
      const { rows } = await tx.execute<HistoryRow>(sql`
        SELECT event.id, event.workspace_id AS "workspaceId", event.deal_id AS "dealId",
               event.from_stage AS "fromStage", event.to_stage AS "toStage",
               event.from_label AS "fromLabel", event.to_label AS "toLabel",
               event.lost_reason AS "lostReason",
               to_char(event.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorTime"
        FROM unnest(${sql.param(dealIds)}::integer[]) AS source(deal_id)
        CROSS JOIN LATERAL (
          SELECT * FROM deal_stage_events
          WHERE workspace_id = ${workspaceId} AND deal_id = source.deal_id
          ${cursor ? sql`AND (changed_at, id) > (${cursor.changedAt}::timestamptz, ${cursor.id}::integer)` : sql.empty()}
          ORDER BY changed_at, id
          LIMIT ${PAGE_SIZE + 1}
        ) event
        ORDER BY event.changed_at, event.id
        LIMIT ${PAGE_SIZE + 1}
      `);
      const page = rows.slice(0, PAGE_SIZE);
      const last = page.at(-1);
      const events: HistoryEvent[] = [];
      const mergedEvents: HistoryEvent[] = [];
      for (const { cursorTime, ...event } of page) {
        // Keep the millisecond ISO format of the response and full precision in the cursor.
        const target = event.dealId === dealId ? events : mergedEvents;
        target.push({ ...event, changedAt: cursorTime.slice(0, 23) + 'Z' });
      }

      return NextResponse.json({
        events,
        mergedEvents,
        historyIncomplete: !firstEvent || firstEvent.fromStage !== null,
        mergedHistoryUnavailable,
        nextCursor: rows.length > PAGE_SIZE && last ? `${last.cursorTime},${last.id}` : null,
      });
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Deal history request failed', error);
    return NextResponse.json({ error: 'Deal history is unavailable.' }, { status: 503 });
  }
}
