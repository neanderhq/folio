'use client';
import { AppInput } from "./controls";
import { useState } from 'react';
import {
  CSV_FIELDS, CSV_MAX_BYTES, NOTE_CSV_FIELDS, NOTE_CSV_MAX_BYTES, NOTE_CSV_MAX_ROWS, parseCsv,
  type ImportMode, type ImportType, type NoteCounts, type NoteRowOutcome,
} from '../shared/csv';
import { AttioButton } from '../src/neander-design-pack/attio/2.0.0/AttioBlocks';

type CsvType = ImportType | 'notes';
type Result = { status: 'preview' | 'completed'; total: number; outcomes: NoteRowOutcome[] } & (
  { counts: { create: number; update: number; unchanged: number; error: number } }
  | { noteCounts: NoteCounts; byTarget: Record<string, NoteCounts>; review?: string }
);
type Props = { type: CsvType; workspaceId: string; canWrite: boolean; onImported: () => Promise<void> };
const labels = { companies: 'Companies', people: 'People', notes: 'Notes' };

export default function CsvTransfer(props: Props) {
  const [type, setType] = useState(props.type);
  return <>
    <label className="field">CSV records<select value={type} onChange={e => setType(e.target.value as CsvType)}>
      <option value="companies">Companies</option>
      <option value="people">People</option>
      {props.canWrite && <option value="notes">Notes</option>}
    </select></label>
    <CsvSection key={type} {...props} type={type} />
  </>;
}

function CsvSection({ type, workspaceId, canWrite, onImported }: Props) {
  const [file, setFile] = useState<File | null>(null), [headers, setHeaders] = useState<string[]>([]), [mapping, setMapping] = useState<Record<string, string>>({}), [mode, setMode] = useState<ImportMode>('upsert');
  const [result, setResult] = useState<Result | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const isNotes = type === 'notes';
  const fields = isNotes ? NOTE_CSV_FIELDS : CSV_FIELDS[type];
  async function choose(next: File | null) {
    setFile(next); setHeaders([]); setMapping({}); setResult(null); setError('');
    if (!next) return;
    if (next.size > (isNotes ? NOTE_CSV_MAX_BYTES : CSV_MAX_BYTES)) {
      setError(isNotes ? 'Notes CSV file exceeds the 512 KiB limit.' : 'CSV file exceeds the 10 MB limit.');
      return;
    }
    setBusy(true);
    try {
      const parsed = parseCsv(await next.text());
      setHeaders(parsed.headers);
      setMapping(Object.fromEntries(fields.map(field => [field, parsed.headers.find(header => header.toLowerCase() === field.toLowerCase()) || ''])));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not read CSV.'); }
    finally { setBusy(false); }
  }
  async function request(action: 'preview' | 'import') {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const form = new FormData(); form.set('action', action); form.set('type', type); form.set('mode', mode); form.set('mapping', JSON.stringify(mapping)); form.set('file', file);
      if (action === 'import' && result && 'review' in result && result.review) form.set('review', result.review);
      const response = await fetch('/api/csv', { method: 'POST', headers: { 'x-workspace-id': workspaceId }, body: form });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'CSV operation failed.');
      setResult(data);
      if (action === 'import') await onImported();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'CSV operation failed.'); }
    finally { setBusy(false); }
  }
  async function download() {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/csv?type=${type}`, { headers: { 'x-workspace-id': workspaceId }, cache: 'no-store' });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || 'Export failed.'); }
      const blob = await response.blob(), url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = `folio-${type}.csv`; link.click(); URL.revokeObjectURL(url);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Export failed.'); }
    finally { setBusy(false); }
  }
  const notesResult = result && 'noteCounts' in result ? result : null;
  const recordResult = result && 'counts' in result ? result : null;
  const toImport = notesResult?.noteCounts.created ?? (recordResult ? recordResult.counts.create + recordResult.counts.update : 0);
  return <section className="panel csv-section"><h2>CSV transfer · {labels[type]}</h2>
    {isNotes ? <p>Import up to {NOTE_CSV_MAX_ROWS} notes per CSV (512 KiB). Use <code>person</code> or <code>deal</code> for <code>targetType</code> and the <code>recordId</code> from the open record’s URL for <code>targetId</code>. To link one note to both timelines, repeat its source note ID, body and timestamp on a row for each target. Use an ISO timestamp with a timezone (for example, <code>2020-01-15T12:00:00Z</code>), or leave it blank to use the import time.</p>
      : <><p>Export records in this workspace. Spreadsheet formulas are made safe. Import is synchronous and limited to 10 MB, 10,000 rows, and the workspace&apos;s 500 records per collection. No background job is created.</p>
      <AttioButton leadingIcon="download" disabled={busy} onClick={() => void download()}>Download {type} CSV</AttioButton></>}
    {canWrite && <><h3>Import {type}</h3><p>{type === 'companies' ? 'Match companies by domain. A domain is required for every imported row.' : type === 'people' ? 'Match people by email. Each row needs the domain of a company already in this workspace.' : 'Preview shows which notes can be created and which are already imported or rejected.'} Review the preview before saving.</p>
      <label className="field">CSV file<AppInput type="file" accept=".csv,text/csv" disabled={busy} onChange={e => void choose(e.target.files?.[0] || null)} /></label>
      {!!headers.length && <><div className="formgrid">{fields.map(field => <label className="field" key={field}>{field}<select disabled={busy} value={mapping[field] || ''} onChange={e => { setMapping(old => ({ ...old, [field]: e.target.value })); setResult(null); }}><option value="">Do not map</option>{headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}</div>
        {!isNotes && <label className="field">Import mode<select disabled={busy} value={mode} onChange={e => { setMode(e.target.value as ImportMode); setResult(null); }}><option value="upsert">Create or update</option><option value="create-only">Create only</option><option value="update-only">Update only</option></select></label>}
        <AttioButton disabled={busy} onClick={() => void request('preview')}>{busy ? 'Working…' : 'Preview rows'}</AttioButton>
      </>}
      {result?.status === 'preview' && <AttioButton variant="primary" disabled={busy || (!toImport && !notesResult?.noteCounts.unchanged)} onClick={() => void request('import')}>{toImport ? `Import ${toImport} ${toImport === 1 ? 'row' : 'rows'}` : 'Confirm import'}</AttioButton>}
    </>}
    {error && <p className="alert" role="alert">{error}</p>}
    {result && <div role="status"><p><strong>{result.status === 'preview' ? 'Preview' : 'Completed'}</strong> · {result.total} rows · {notesResult
      ? <>{notesResult.noteCounts.created} {result.status === 'preview' ? 'ready to create' : 'created'}, {notesResult.noteCounts.unchanged} unchanged, {notesResult.noteCounts.rejected} rejected.</>
      : recordResult && <>{recordResult.counts.create} created{result.status === 'preview' ? ' planned' : ''}, {recordResult.counts.update} updated{result.status === 'preview' ? ' planned' : ''}, {recordResult.counts.unchanged} unchanged, {recordResult.counts.error} failed.</>}</p>
      {notesResult && Object.keys(notesResult.byTarget).length > 0 && <div className="csv-results"><table><thead><tr><th>Target</th><th>{result.status === 'preview' ? 'Ready to create' : 'Created'}</th><th>Unchanged</th><th>Rejected</th></tr></thead><tbody>{Object.entries(notesResult.byTarget).map(([target, counts]) => <tr key={target}><th scope="row">{target.replace(':', ' #')}</th><td>{counts.created}</td><td>{counts.unchanged}</td><td>{counts.rejected}</td></tr>)}</tbody></table></div>}
      <div className="csv-results"><table><thead><tr><th>CSV row</th><th>Outcome</th>{isNotes && <th>Target</th>}<th>{isNotes ? 'Note ID' : 'Record ID'}</th><th>Detail</th></tr></thead><tbody>{result.outcomes.map(outcome => <tr key={outcome.row}><td>{outcome.row}</td><td>{outcome.action}</td>{isNotes && <td>{outcome.target ? `${outcome.target.type} #${outcome.target.id}` : '—'}{outcome.targetName && <div>{outcome.targetName}</div>}</td>}<td>{outcome.id ?? '—'}</td><td>{outcome.message}{outcome.body && <><div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{outcome.body}</div><small>{outcome.sourceNoteId} · {outcome.sourceTimestamp ?? 'Uses import time'}</small></>}</td></tr>)}</tbody></table></div></div>}
  </section>;
}
