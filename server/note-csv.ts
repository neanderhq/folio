import { dealTeamScope } from './record-visibility';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, inArray, notExists } from 'drizzle-orm';
import { NOTE_CSV_FIELDS, NOTE_CSV_MAX_ROWS, type NoteCounts, type NoteRowOutcome, type NoteTarget, type parseCsv } from '../shared/csv';
import { CRM_COLLECTION_LIMIT } from '../shared/crm';
import { AccessError } from './access-error';
import { getDb } from './db';
import { followupLock } from './followups';
import { deals, memberships, noteImports, notes, people, recordChanges, sessions } from './schema';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Parsed = ReturnType<typeof parseCsv>;
type Candidate = {
  target: NoteTarget;
  sourceNoteId: string;
  body: string;
  sourceTimestamp: string | null;
  fingerprint: string;
};
type Planned = NoteRowOutcome & { candidate?: Candidate };
export class NoteCsvError extends Error { constructor(message: string, public status = 400) { super(message); } }

export function noteAuditOrigin(noteId: number, targetType: string, targetId: number) {
  return {
    'Original note ID': { from: null, to: noteId },
    'Original target type': { from: null, to: targetType },
    'Original target ID': { from: null, to: targetId },
  };
}

export function ordinaryNote() {
  return notExists(getDb().select({ noteId: noteImports.noteId }).from(noteImports)
    .where(and(eq(noteImports.workspaceId, notes.workspaceId), eq(noteImports.noteId, notes.id))));
}

function timestamp(value: string) {
  if (!value) return null;
  const date = /^([1-9]\d{3}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value)?.[1];
  const day = date && new Date(date);
  const time = new Date(value);
  if (!day || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date || !Number.isFinite(+time)) return undefined;
  return time.toISOString();
}

function readRows({ headers, rows }: Parsed, mapping: Record<string, string>): Planned[] {
  if (!rows.length || rows.length > NOTE_CSV_MAX_ROWS) throw new NoteCsvError(`Choose a CSV with 1–${NOTE_CSV_MAX_ROWS} note rows.`);
  const columns = NOTE_CSV_FIELDS.map(field => {
    const header = mapping[field];
    if (!header && field === 'sourceTimestamp') return -1;
    const index = headers.indexOf(header);
    if (index === -1) throw new NoteCsvError(`Map ${field} to a CSV header.`);
    return index;
  });
  const mapped = columns.filter(index => index >= 0);
  if (new Set(mapped).size !== mapped.length) throw new NoteCsvError('Map each note field to a different CSV header.');
  return rows.map(({ row, cells }) => {
    const [rawType, rawId, rawSourceId, body, rawTimestamp] = columns.map(index => cells[index] ?? '');
    const sourceNoteId = rawSourceId.trim(), key = rawId.trim(), label = rawType.trim();
    const type = label === 'contact' ? 'person' : label;
    const id = Number(key);
    const target: NoteTarget | undefined = (type === 'person' || type === 'deal') && /^[1-9]\d*$/.test(key) && id <= 2147483647
      ? { type, id } : undefined;
    const rejected = (message: string): Planned => ({ row, action: 'error', target, message });
    if (cells.length !== headers.length) return rejected('Row has the wrong number of cells.');
    if (!target) return rejected('Use a person or deal and its numeric Neander CRM record ID. Names and other ambiguous keys are invalid.');
    if (!sourceNoteId || sourceNoteId.length > 200) return rejected('Source note ID must be 1–200 characters.');
    if (!body.trim() || body.length > 2000) return rejected('Note body must be 1–2,000 characters.');
    const sourceTimestamp = timestamp(rawTimestamp.trim());
    if (sourceTimestamp === undefined) return rejected('Use an ISO timestamp with a timezone, or leave it blank.');
    const fingerprint = createHash('sha256').update(JSON.stringify([body, sourceTimestamp])).digest('hex');
    return {
      row, action: 'create', target, sourceNoteId, body, sourceTimestamp, message: 'Ready to import.',
      candidate: { target, body, sourceTimestamp, sourceNoteId, fingerprint },
    };
  });
}

const targetKey = ({ type, id }: NoteTarget) => `${type}:${id}`;
const mappingKey = (sourceNoteId: string, type: string, id: number) => JSON.stringify([sourceNoteId, type, id]);

async function plan(reader: Db | Tx, workspaceId: string, actorId: string, rows: Planned[], reviewed?: Set<number>) {
  const candidates = rows.flatMap(row => row.candidate ? [row.candidate] : []);
  if (!candidates.length) return rows;
  const ids = (type: NoteTarget['type']) => candidates.filter(value => value.target.type === type).map(value => value.target.id);
  const targets = (table: typeof people | typeof deals, keys: number[]) => keys.length
    ? reader.select({ id: table.id, name: table.name, deletedAt: table.deletedAt }).from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, keys), table === deals ? dealTeamScope(actorId, 'write') : undefined))
    : [];
  const [contacts, opportunities, previous, presentNotes] = await Promise.all([
    targets(people, ids('person')),
    targets(deals, ids('deal')),
    reader.select({
      sourceNoteId: noteImports.sourceNoteId, fingerprint: noteImports.fingerprint,
      targetType: noteImports.targetType, targetId: noteImports.targetId,
      noteId: notes.id, currentTargetId: notes.targetId,
    }).from(noteImports).leftJoin(notes, and(eq(notes.id, noteImports.noteId), eq(notes.workspaceId, noteImports.workspaceId)))
      .where(and(eq(noteImports.workspaceId, workspaceId), inArray(noteImports.sourceNoteId, [...new Set(candidates.map(value => value.sourceNoteId))])))
      .orderBy(noteImports.targetId),
    reader.select({ id: notes.id }).from(notes).where(eq(notes.workspaceId, workspaceId)).limit(CRM_COLLECTION_LIMIT),
  ]);
  const records = { person: new Map(contacts.map(record => [record.id, record])), deal: new Map(opportunities.map(record => [record.id, record])) };
  const imported = new Map<string, typeof previous[number]>();
  for (const item of previous) {
    const key = mappingKey(item.sourceNoteId, item.targetType, item.currentTargetId ?? item.targetId);
    // Both records may already have a mapping when merged. Prefer a surviving note over a tombstone.
    if (!imported.get(key)?.noteId) imported.set(key, item);
  }
  const fingerprints = new Map<string, Set<string>>();
  for (const { sourceNoteId, fingerprint } of [...previous, ...candidates]) {
    const seen = fingerprints.get(sourceNoteId) ?? new Set<string>();
    seen.add(fingerprint);
    fingerprints.set(sourceNoteId, seen);
  }

  const seen = new Set<string>();
  let capacity = CRM_COLLECTION_LIMIT - presentNotes.length;
  return rows.map((row): Planned => {
    if (!row.candidate) return row;
    const { target, sourceNoteId } = row.candidate;
    const record = records[target.type].get(target.id);
    const reject = (message: string): Planned => ({ ...row, action: 'error', message });
    if (!record) return reject('Target was not found in this workspace.');
    if (record.deletedAt) return reject('Target is archived.');
    if (fingerprints.get(sourceNoteId)!.size > 1) return reject('This source note ID has conflicting content or timestamps.');
    const key = mappingKey(sourceNoteId, target.type, target.id);
    if (seen.has(key)) return reject('Repeated source note and target mapping.');
    seen.add(key);
    if (reviewed && !reviewed.has(row.row)) return reject('This row was not eligible in the preview. Preview again to include it.');
    const saved = imported.get(key);
    if (saved) return { ...row, targetName: record.name, action: 'unchanged', id: saved.noteId ?? undefined, message: saved.noteId ? 'Already imported.' : 'Already imported. The note has since been removed.' };
    if (capacity <= 0) return reject(`The workspace has reached its ${CRM_COLLECTION_LIMIT}-note limit.`);
    capacity--;
    return { ...row, targetName: record.name };
  });
}

// The internal random session ID stays on the server. The browser receives only the
// preview signature, which binds the file, workspace, mapping and eligible rows.
function signature(sessionId: string, workspaceId: string, text: string, mapping: Record<string, string>, eligible: string) {
  return createHmac('sha256', sessionId).update(JSON.stringify([
    'folio-note-csv-v1', workspaceId, text, NOTE_CSV_FIELDS.map(field => mapping[field] || ''), eligible,
  ])).digest();
}

function receipt(status: 'preview' | 'completed', rows: Planned[]) {
  const blank = (): NoteCounts => ({ created: 0, unchanged: 0, rejected: 0 });
  const counts = blank(), byTarget: Record<string, NoteCounts> = {};
  for (const row of rows) {
    const field = row.action === 'error' ? 'rejected' : row.action === 'create' ? 'created' : 'unchanged';
    counts[field]++;
    if (row.target) {
      const key = targetKey(row.target);
      (byTarget[key] ??= blank())[field]++;
    }
  }
  return {
    status, total: rows.length, noteCounts: counts, byTarget,
    outcomes: rows.map(({ row, action, target, targetName, sourceNoteId, body, sourceTimestamp, id, message }) => ({
      row, action, target, targetName, id, message,
      ...(status === 'preview' ? { sourceNoteId, body, sourceTimestamp } : {}),
    })),
  };
}

export async function transferNotes(options: {
  action: 'preview' | 'import'; workspaceId: string; actorId: string; session: string;
  text: string; mapping: Record<string, string>; parsed: Parsed; review: FormDataEntryValue | null;
}) {
  const { action, workspaceId, actorId, session, text, mapping, parsed, review } = options;
  const rows = readRows(parsed, mapping);
  const db = getDb();
  const [authenticated] = await db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.tokenHash, createHash('sha256').update(session).digest('hex')),
    eq(sessions.userId, actorId),
    gt(sessions.expiresAt, new Date()),
  )).limit(1);
  if (!authenticated) throw new AccessError('Sign in to continue.', 401);
  if (action === 'preview') {
    const planned = await db.transaction(tx => plan(tx, workspaceId, actorId, rows), { isolationLevel: 'repeatable read', accessMode: 'read only' });
    const eligible = planned.filter(row => row.action !== 'error').map(row => row.row).join(',');
    const token = `${eligible}.${signature(authenticated.id, workspaceId, text, mapping, eligible).toString('hex')}`;
    return { ...receipt('preview', planned), review: token };
  }
  const match = typeof review === 'string' && /^([0-9,]{0,400})\.([0-9a-f]{64})$/.exec(review);
  if (!match || !timingSafeEqual(Buffer.from(match[2], 'hex'), signature(authenticated.id, workspaceId, text, mapping, match[1]))) {
    throw new NoteCsvError('Preview this file and mapping before confirming the import.', 409);
  }
  const reviewed = new Set(match[1] ? match[1].split(',').map(Number) : []);
  const outcomes = await db.transaction(async tx => {
    // Share the lock with manual note creation and record archive/merge operations.
    await tx.execute(followupLock(workspaceId));
    const [member] = await tx.select({ role: memberships.role }).from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, actorId))).for('share');
    if (member?.role !== 'Admin' && member?.role !== 'Member') throw new AccessError('You cannot import notes into this workspace.', 403);

    const planned = await plan(tx, workspaceId, actorId, rows, reviewed);
    const mappings: (typeof noteImports.$inferInsert)[] = [];
    const audit: (typeof recordChanges.$inferInsert)[] = [];
    for (const row of planned) {
      if (row.action !== 'create' || !row.candidate) continue;
      const { target, body, sourceTimestamp, sourceNoteId, fingerprint } = row.candidate;
      const [saved] = await tx.insert(notes).values({
        workspaceId, targetType: target.type, targetId: target.id, body,
        ...(sourceTimestamp ? { createdAt: new Date(sourceTimestamp) } : {}),
      }).returning({ id: notes.id });
      mappings.push({ workspaceId, sourceNoteId, targetType: target.type, targetId: target.id, fingerprint, noteId: saved.id });
      audit.push({
        workspaceId, actorId, recordType: 'note', recordId: saved.id, version: 1,
        changes: {
          ...noteAuditOrigin(saved.id, target.type, target.id),
          'CSV source note ID': { from: null, to: sourceNoteId },
          'Source timestamp': { from: null, to: sourceTimestamp },
        },
      });
      row.id = saved.id;
      row.message = 'Note created.';
    }
    if (mappings.length) {
      await tx.insert(noteImports).values(mappings);
      await tx.insert(recordChanges).values(audit);
    }
    return planned;
  }, { isolationLevel: 'read committed' });
  return receipt('completed', outcomes);
}
