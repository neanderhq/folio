'use client';

import { useEffect, useState } from 'react';
import { AppButton } from './controls';

type Event = {
  id: number;
  dealId: number;
  fromStage: string | null;
  toStage: string;
  fromLabel: string | null;
  toLabel: string | null;
  changedAt: string;
  lostReason: string | null;
};

type HistoryPage = {
  events: Event[];
  mergedEvents: Event[];
  historyIncomplete: boolean;
  mergedHistoryUnavailable: boolean;
  nextCursor: string | null;
};

export default function DealHistory({ workspaceId, dealId, stage }: { workspaceId: string; dealId: number; stage: string }) {
  return <HistoryPanel key={JSON.stringify([workspaceId, dealId, stage])} workspaceId={workspaceId} dealId={dealId} />;
}

function HistoryPanel({ workspaceId, dealId }: { workspaceId: string; dealId: number }) {
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const cursor = cursors.at(-1);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ dealId: String(dealId) });
    if (cursor) params.set('cursor', cursor);
    void fetch(`/api/deals/history?${params}`, {
      cache: 'no-store',
      headers: { 'x-workspace-id': workspaceId },
      signal: controller.signal,
    }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load stage history.');
      if (!controller.signal.aborted) setPage(result);
    }).catch(error => {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : 'Could not load stage history.');
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [workspaceId, dealId, cursor, retry]);

  function load(next: string[]) {
    setLoading(true);
    setError('');
    setCursors(next);
  }

  return <section className="panel" aria-busy={loading}>
    <h2>Stage history</h2>
    {loading && <p role="status">Loading stage history…</p>}
    {error && <p role="alert">{error}</p>}
    {page?.historyIncomplete && <p className="muted">Older stage changes were not recorded, so this history starts with the first tracked change.</p>}
    {page?.mergedHistoryUnavailable && <p className="muted">This deal has too many merged records to display their stage history.</p>}
    {!loading && !error && page && <>
      {page.events.map(event => <HistoryEntry key={event.id} event={event} />)}
      {page.mergedEvents.length > 0 && <>
        <h3>Earlier merged deals</h3>
        {page.mergedEvents.map(event => <HistoryEntry key={event.id} event={event} merged />)}
      </>}
    </>}
    {(cursors.length > 0 || page?.nextCursor || error) && <div className="view-actions">
      <AppButton type="button" disabled={loading || cursors.length === 0}
        onClick={() => load(cursors.slice(0, -1))}>Previous page</AppButton>
      <AppButton type="button" disabled={loading || Boolean(error) || !page?.nextCursor}
        onClick={() => { if (page?.nextCursor) load([...cursors, page.nextCursor]); }}>Next page</AppButton>
      {error && <AppButton type="button" onClick={() => { load(cursors); setRetry(retry + 1); }}>Retry</AppButton>}
    </div>}
  </section>;
}

function HistoryEntry({ event, merged = false }: { event: Event; merged?: boolean }) {
  return <div className="activityitem">
    <strong>{merged && `Deal #${event.dealId}: `}{event.fromLabel || event.fromStage || 'Created'} → {event.toLabel || event.toStage}</strong>
    <small>{new Date(event.changedAt).toLocaleString()}</small>
    {event.lostReason && <p>Lost reason: {event.lostReason}</p>}
  </div>;
}
