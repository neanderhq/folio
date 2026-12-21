import { NextResponse } from 'next/server';
import { and, eq, isNull } from 'drizzle-orm';
import { AccessError, workspaceAccess } from '../../../../server/auth';
import { getDb } from '../../../../server/db';
import { DEAL_HISTORY_PAGE_SIZE, dealHistoryPageQuery, type DealHistoryEvent, type DealHistoryRow } from '../../../../server/deal-history';
import { deals, dealStageEvents } from '../../../../server/schema';
import { dealTeamScope, visibleToRole } from '../../../../server/record-visibility';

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

      const { rows } = await tx.execute<DealHistoryRow>(dealHistoryPageQuery(workspaceId, dealId, cursor));
      const page = rows.slice(0, DEAL_HISTORY_PAGE_SIZE);
      const last = page.at(-1);
      const events: DealHistoryEvent[] = [];
      const mergedEvents: DealHistoryEvent[] = [];
      for (const { cursorTime, ...event } of page) {
        // Keep the millisecond ISO format of the response and full precision in the cursor.
        const target = event.dealId === dealId ? events : mergedEvents;
        target.push({ ...event, changedAt: cursorTime.slice(0, 23) + 'Z' });
      }

      return NextResponse.json({
        events,
        mergedEvents,
        historyIncomplete: !firstEvent || firstEvent.fromStage !== null,
        nextCursor: rows.length > DEAL_HISTORY_PAGE_SIZE && last ? `${last.cursorTime},${last.id}` : null,
      });
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  } catch (error) {
    if (error instanceof AccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Deal history request failed', error);
    return NextResponse.json({ error: 'Deal history is unavailable.' }, { status: 503 });
  }
}
