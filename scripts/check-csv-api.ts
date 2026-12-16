import assert from 'node:assert/strict';
import { Client } from 'pg';
import { POST as authPost, GET as authGet } from './support/auth-fixture';
import { GET as csvGet, POST as csvPost } from '../app/api/csv/route';
import { GET as crmGet } from '../app/api/crm/route';
import { GET as historyGet } from '../app/api/records/history/route';
import { POST as lifecyclePost } from '../app/api/records/lifecycle/route';
import { csvCell, parseCsv } from '../shared/csv';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const client = new Client({ connectionString: process.env.DATABASE_URL });
const origin = process.env.FOLIO_APP_URL || 'http://localhost';
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const users: string[] = [], workspaces: string[] = [];
async function register(label: string) {
  const email = `${label}-${stamp}@example.test`;
  const response = await authPost(new Request(`${origin}/api/auth`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'register', email, password: 'strong test password 123', workspaceName: label }) }));
  assert.equal(response.status, 201);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const me = await authGet(new Request(`${origin}/api/auth`, { headers: { cookie } }));
  const data = await me.json(); users.push(data.user.id); workspaces.push(data.workspaces[0].id);
  return { email, cookie, userId: data.user.id as string, workspaceId: data.workspaces[0].id as string };
}
function csvRequest(account: { cookie: string; workspaceId: string }, type: string, csv: string, action = 'import', mode = 'upsert', mapping?: object, review?: string) {
  const form = new FormData(); form.set('action', action); form.set('type', type); form.set('mode', mode);
  form.set('mapping', JSON.stringify(mapping || (type === 'companies' ? { domain: 'Domain', name: 'Name', description: 'Description' } : { email: 'Email', name: 'Name', companyDomain: 'Company' })));
  form.set('file', new File([csv], 'test.csv', { type: 'text/csv' }));
  if (review) form.set('review', review);
  return new Request(`${origin}/api/csv`, { method: 'POST', headers: { origin, cookie: account.cookie, 'x-workspace-id': account.workspaceId }, body: form });
}
type Account = Awaited<ReturnType<typeof register>>;
async function notesRegression(a: Account, b: Account, viewer: Account, companyId: number) {
  const workspace = a.workspaceId;
  const [person, archived, restored] = (await client.query(
    "INSERT INTO people (workspace_id, company_id, name, deleted_at) VALUES ($1,$2,'Fictional contact',null), ($1,$2,'Archived',now()), ($1,$2,'Restored later',now()) RETURNING id",
    [workspace, companyId],
  )).rows;
  const deal = (await client.query(
    "INSERT INTO deals (workspace_id, company_id, person_id, name, owner) VALUES ($1,$2,$3,'Fictional deal','Test') RETURNING id",
    [workspace, companyId, person.id],
  )).rows[0];
  const foreignCompany = (await client.query("INSERT INTO companies (workspace_id,name) VALUES ($1,'Foreign company') RETURNING id", [b.workspaceId])).rows[0];
  const foreign = (await client.query("INSERT INTO people (workspace_id,company_id,name) VALUES ($1,$2,'Private foreign contact') RETURNING id", [b.workspaceId, foreignCompany.id])).rows[0];
  await client.query("INSERT INTO notes (workspace_id,target_type,target_id,body) VALUES ($1,'person',$2,'Recent contact'), ($1,'deal',$3,'Recent deal')", [workspace, person.id, deal.id]);
  const header = 'targetType,targetId,sourceNoteId,body,sourceTimestamp\n';
  const csv = header + [
    `person,${person.id},p,Old contact note,2019-01-01T00:00:00Z`,
    `deal,${deal.id},d,Old deal note,2019-01-01T00:00:00Z`,
    `contact,${person.id},both,Shared note,2020-01-01T00:00:00Z`,
    `deal,${deal.id},both,Shared note,2019-12-31T19:00:00-05:00`,
    `person,${person.id},both,Shared note,2020-01-01T00:00:00Z`,
    `person,${archived.id},archived,Archived note,`,
    `person,${foreign.id},foreign,Foreign note,`,
    'deal,2147483647,missing,Missing note,',
    'person,Fictional contact,ambiguous,Other note,',
    `person,${person.id},bad,Invalid date,2020-02-30T00:00:00Z`,
    `person,${restored.id},restore,Restored after preview,`,
  ].join('\n');
  const mapping = Object.fromEntries(header.trim().split(',').map(field => [field, field]));
  const send = (file: string, action = 'preview', review?: string, account = a) => csvPost(csvRequest(account, 'notes', file, action, '', mapping, review));
  const read = async (path: string, account = a) => (path.startsWith('/api/crm') ? crmGet : historyGet)(
    new Request(origin + path, { headers: { cookie: account.cookie, 'x-workspace-id': account.workspaceId } }),
  );
  async function persisted(workspaceId: string) {
    const notes = (await client.query('SELECT * FROM notes WHERE workspace_id=$1 ORDER BY id', [workspaceId])).rows;
    const mappings = (await client.query('SELECT * FROM crm_note_imports WHERE workspace_id=$1 ORDER BY note_id', [workspaceId])).rows;
    const audit = (await client.query('SELECT * FROM record_changes WHERE workspace_id=$1 ORDER BY id', [workspaceId])).rows;
    return { notes, mappings, audit };
  }
  const before = await persisted(workspace);
  const otherBefore = await persisted(b.workspaceId);
  const preview = await send(csv);
  assert.equal(preview.status, 200);
  const previewData = await preview.json();
  assert.deepEqual(previewData.noteCounts, { created: 4, unchanged: 0, rejected: 7 });
  assert.match(previewData.outcomes[4].message, /Repeated/);
  assert.match(previewData.outcomes[5].message, /archived/);
  assert.equal(previewData.outcomes[6].message, previewData.outcomes[7].message);
  assert.ok(!JSON.stringify(previewData).includes('Private foreign contact'));
  assert.deepEqual(await persisted(workspace), before, 'Preview leaves notes, mappings and audit unchanged');
  assert.equal((await send(csv, 'import')).status, 409);
  assert.equal((await send(csv.replace('Old contact note', 'Unreviewed'), 'import', previewData.review)).status, 409);
  assert.equal((await send(csv, 'import', previewData.review, { ...a, cookie: b.cookie })).status, 404);
  assert.equal((await send(csv, 'import', previewData.review, b)).status, 409);
  assert.equal((await send(csv, 'preview', undefined, { ...viewer, workspaceId: a.workspaceId })).status, 403);
  assert.equal((await send(csv, 'import', previewData.review, { ...viewer, workspaceId: a.workspaceId })).status, 403);
  // A row that was rejected cannot become eligible merely because its target was restored.
  await client.query('UPDATE people SET deleted_at=null WHERE id=$1', [restored.id]);
  const responses = await Promise.all([send(csv, 'import', previewData.review), send(csv, 'import', previewData.review)]);
  for (const response of responses) assert.equal(response.status, 200);
  const receipts = await Promise.all(responses.map(response => response.json()));
  const saved = receipts.find(item => item.noteCounts.created === 4);
  const retry = receipts.find(item => item.noteCounts.unchanged === 4);
  assert.ok(saved && retry, 'Concurrent retries must reconcile four created and four unchanged across two receipts');
  assert.deepEqual(saved.noteCounts, { created: 4, unchanged: 0, rejected: 7 });
  assert.deepEqual(retry.noteCounts, { created: 0, unchanged: 4, rejected: 7 });
  assert.deepEqual(saved.byTarget[`person:${person.id}`], { created: 2, unchanged: 0, rejected: 2 });
  assert.deepEqual(saved.byTarget[`deal:${deal.id}`], { created: 2, unchanged: 0, rejected: 0 });
  assert.match(saved.outcomes[10].message, /not eligible/);
  const after = await persisted(workspace);
  const approved = [
    ['p', 'person', person.id, 'Old contact note', '2019-01-01T00:00:00.000Z'],
    ['d', 'deal', deal.id, 'Old deal note', '2019-01-01T00:00:00.000Z'],
    ['both', 'person', person.id, 'Shared note', '2020-01-01T00:00:00.000Z'],
    ['both', 'deal', deal.id, 'Shared note', '2020-01-01T00:00:00.000Z'],
  ] as const;
  assert.deepEqual(after.mappings.map(row => [row.source_note_id, row.target_type, row.target_id, row.note_id]),
    approved.map(([source, type, target], index) => [source, type, target, saved.outcomes[index].id]));
  assert.deepEqual(after.notes.slice(0, before.notes.length), before.notes);
  assert.deepEqual(after.notes.slice(before.notes.length).map(row => [row.id, row.target_type, row.target_id, row.body, row.created_at.toISOString()]),
    approved.map(([, type, target, body, timestamp], index) => [saved.outcomes[index].id, type, target, body, timestamp]));
  assert.deepEqual(after.audit.slice(0, before.audit.length), before.audit);
  assert.deepEqual(after.audit.slice(before.audit.length).map(row => [row.record_type, row.record_id, row.actor_id, row.version, row.changes]),
    approved.map(([source, , , , timestamp], index) => ['note', saved.outcomes[index].id, a.userId, 1, {
      'CSV source note ID': { from: null, to: source }, 'Source timestamp': { from: null, to: timestamp },
    }]));
  assert.deepEqual(await persisted(b.workspaceId), otherBefore, 'Mixed commit leaves the other workspace unchanged');
  assert.equal((await send(csv + '\n"unclosed', 'import', previewData.review)).status, 400);
  assert.deepEqual(await persisted(workspace), after, 'Malformed commit leaves notes, mappings and audit unchanged');
  assert.deepEqual(await persisted(b.workspaceId), otherBefore, 'Malformed commit leaves the other workspace unchanged');
  const reloaded = (await (await read('/api/crm')).json()).notes;
  assert.equal(reloaded.length, 6);
  assert.deepEqual(reloaded.filter((note: { targetType: string; targetId: number }) => note.targetType === 'person' && note.targetId === person.id).map((note: { body: string }) => note.body), ['Old contact note', 'Shared note', 'Recent contact']);
  assert.deepEqual(reloaded.filter((note: { targetType: string; targetId: number }) => note.targetType === 'deal' && note.targetId === deal.id).map((note: { body: string }) => note.body), ['Old deal note', 'Shared note', 'Recent deal']);
  const historyPath = `/api/records/history?type=note&id=${saved.outcomes[2].id}`;
  const history = (await (await read(historyPath)).json()).changes;
  assert.equal(history[0].actorEmail, a.email);
  assert.equal(history[0].changes['Source timestamp'].to, '2020-01-01T00:00:00.000Z');
  const viewerAccess = { ...viewer, workspaceId: workspace };
  const viewerCrm = await read('/api/crm', viewerAccess);
  assert.equal(viewerCrm.status, 200);
  assert.deepEqual((await viewerCrm.json()).notes.map((note: { id: number }) => note.id), before.notes.map(note => note.id));
  assert.equal((await read(historyPath, viewerAccess)).status, 404);
  assert.equal((await read(`/api/records/history?type=note&id=${before.notes[0].id}`, viewerAccess)).status, 200);
  assert.equal((await read(historyPath, b)).status, 404);
  assert.equal((await (await read('/api/crm', b)).json()).notes.length, 0);
  const conflict = await (await send(header + `person,${person.id},both,Changed,2020-01-01T00:00:00Z`)).json();
  assert.match(conflict.outcomes[0].message, /conflicting/);
  const internalConflict = await (await send(header + `person,${person.id},collision,Different,\ndeal,${deal.id},collision,Content,`)).json();
  assert.equal(internalConflict.noteCounts.rejected, 2);
  assert.equal((await send(header + '"unclosed')).status, 400);
  assert.equal((await send(header + `person,${person.id},oversize,${'x'.repeat(512 * 1024)},`)).status, 413);
  assert.equal((await send(header + `person,${person.id},large batch,Note,\n`.repeat(101))).status, 400);
  const staleCsv = header + `person,${restored.id},stale,Archived after preview,`;
  const stale = await (await send(staleCsv)).json();
  assert.equal(stale.noteCounts.created, 1);
  await client.query('UPDATE people SET deleted_at=now() WHERE id=$1', [restored.id]);
  const revalidated = await (await send(staleCsv, 'import', stale.review)).json();
  assert.deepEqual(revalidated.noteCounts, { created: 0, unchanged: 0, rejected: 1 });
  assert.match(revalidated.outcomes[0].message, /archived/);
  await client.query('DELETE FROM notes WHERE id=$1', [saved.outcomes[2].id]);
  const replay = await (await send(csv, 'import', previewData.review)).json();
  assert.match(replay.outcomes[2].message, /removed/);
  assert.equal(replay.noteCounts.created, 0);

  const [source, survivor] = (await client.query(
    "INSERT INTO people (workspace_id, company_id, name) VALUES ($1,$2,'Merge source'), ($1,$2,'Merge survivor') RETURNING id",
    [workspace, companyId],
  )).rows;
  const mergeCsv = (targetId: number) => header + `person,${targetId},merge-note,Note that follows the merge,2021-01-01T00:00:00Z`;
  const sourcePreview = await (await send(mergeCsv(source.id))).json();
  const sourceCommit = await send(mergeCsv(source.id), 'import', sourcePreview.review);
  assert.equal(sourceCommit.status, 200);
  const sourceReceipt = await sourceCommit.json();
  assert.deepEqual(sourceReceipt.noteCounts, { created: 1, unchanged: 0, rejected: 0 });
  const movedId = sourceReceipt.outcomes[0].id;
  const movedPath = `/api/records/history?type=note&id=${movedId}`;
  const beforeMerge = await (await read(movedPath)).json();
  const merge = (action: string, extra = {}) => lifecyclePost(new Request(origin + '/api/records/lifecycle', {
    method: 'POST', headers: { origin, cookie: a.cookie, 'x-workspace-id': workspace, 'content-type': 'application/json' },
    body: JSON.stringify({ action, type: 'person', sourceId: source.id, targetId: survivor.id, ...extra }),
  }));
  const mergePreview = await merge('previewMerge');
  assert.equal(mergePreview.status, 200);
  const { snapshot } = await mergePreview.json();
  assert.equal((await merge('merge', { snapshot, resolutions: { name: 'target' } })).status, 200);
  const survivorPreview = await (await send(mergeCsv(survivor.id))).json();
  const survivorCommit = await send(mergeCsv(survivor.id), 'import', survivorPreview.review);
  assert.equal(survivorCommit.status, 200);
  const survivorReceipt = await survivorCommit.json();
  assert.deepEqual(survivorReceipt.noteCounts, { created: 0, unchanged: 1, rejected: 0 });
  assert.equal(survivorReceipt.outcomes[0].id, movedId);
  const merged = (await (await read('/api/crm')).json()).notes;
  assert.deepEqual(merged.filter((note: { targetType: string; targetId: number }) => note.targetType === 'person' && note.targetId === survivor.id)
    .map((note: { id: number }) => note.id), [movedId]);
  assert.deepEqual(await (await read(movedPath)).json(), beforeMerge, 'The merge preserves original import provenance');
  await client.query('DELETE FROM notes WHERE id=$1', [movedId]);
  const removed = await (await send(mergeCsv(survivor.id), 'import', survivorPreview.review)).json();
  assert.deepEqual(removed.noteCounts, { created: 0, unchanged: 1, rejected: 0 });
  assert.match(removed.outcomes[0].message, /removed/);
}
async function main() {
  await client.connect();
  try {
    const a = await register('csv-a'), b = await register('csv-b');
    const companyCsv = 'Domain,Name,Description\r\nexample.test,"=HYPERLINK(\""bad\"" )",Safe\r\nexample.test,Second,Duplicate\r\nbad domain,Bad,Bad\r\n';
    const preview = await csvPost(csvRequest(a, 'companies', companyCsv, 'preview'));
    assert.equal(preview.status, 200); const previewData = await preview.json();
    assert.deepEqual(previewData.outcomes.map((x: { action: string }) => x.action), ['create', 'error', 'error']);
    const imported = await csvPost(csvRequest(a, 'companies', companyCsv));
    assert.equal(imported.status, 200); const result = await imported.json();
    assert.deepEqual(result.outcomes.map((x: { action: string }) => x.action), ['create', 'error', 'error']);
    const retry = await csvPost(csvRequest(a, 'companies', companyCsv, 'import', 'create-only'));
    assert.equal((await retry.json()).outcomes[0].action, 'unchanged');
    const companyId = result.outcomes[0].id;
    const exported = await csvGet(new Request(`${origin}/api/csv?type=companies`, { headers: { cookie: a.cookie, 'x-workspace-id': a.workspaceId } }));
    assert.equal(exported.status, 200); const text = await exported.text();
    assert.ok(text.includes("'=HYPERLINK")); assert.equal(parseCsv(text).rows.length, 1);
    for (const value of ['=1+1', '+1', '-1', '@SUM(1)', '  =1']) assert.ok(csvCell(value).startsWith('"\''));
    const updateOnly = await csvPost(csvRequest(a, 'companies', 'Domain,Name\r\nexample.test,Renamed\r\nmissing.test,Missing\r\n', 'import', 'update-only', { domain: 'Domain', name: 'Name' }));
    assert.deepEqual((await updateOnly.json()).outcomes.map((x: { action: string }) => x.action), ['update', 'error']);
    const upsertRetry = await csvPost(csvRequest(a, 'companies', 'Domain,Name\r\nexample.test,Renamed\r\n', 'import', 'upsert', { domain: 'Domain', name: 'Name' }));
    assert.equal((await upsertRetry.json()).outcomes[0].action, 'unchanged');
    const otherExport = await csvGet(new Request(`${origin}/api/csv?type=companies`, { headers: { cookie: b.cookie, 'x-workspace-id': b.workspaceId } }));
    assert.equal(parseCsv(await otherExport.text()).rows.length, 0);
    assert.equal((await csvGet(new Request(`${origin}/api/csv?type=companies`))).status, 401);
    assert.equal((await csvPost(csvRequest({ cookie: '', workspaceId: a.workspaceId }, 'companies', 'Domain,Name\nno.test,No', 'preview', 'upsert', { domain: 'Domain', name: 'Name' }))).status, 401);
    assert.equal((await csvGet(new Request(`${origin}/api/csv?type=companies`, { headers: { cookie: b.cookie, 'x-workspace-id': a.workspaceId } }))).status, 404);
    const personCsv = 'Email,Name,Company\r\nSAM@EXAMPLE.TEST,Sam,example.test\r\n';
    const peopleResult = await csvPost(csvRequest(a, 'people', personCsv)); assert.equal(peopleResult.status, 200);
    assert.equal((await peopleResult.json()).outcomes[0].action, 'create');
    const peopleRetry = await csvPost(csvRequest(a, 'people', personCsv)); assert.equal((await peopleRetry.json()).outcomes[0].action, 'unchanged');
    await client.query('INSERT INTO people (workspace_id,company_id,name,email) VALUES ($1,$2,$3,$4)', [a.workspaceId, companyId, 'Duplicate person', 'sam@example.test']);
    const peopleDuplicate = await csvPost(csvRequest(a, 'people', personCsv, 'preview'));
    assert.equal((await peopleDuplicate.json()).outcomes[0].action, 'error');
    await client.query('DELETE FROM people WHERE workspace_id=$1 AND name=$2', [a.workspaceId, 'Duplicate person']);
    const missingCompany = await csvPost(csvRequest(b, 'people', personCsv, 'preview'));
    assert.equal((await missingCompany.json()).outcomes[0].action, 'error');
    assert.equal((await csvPost(csvRequest(a, 'companies', 'Domain,Name\n"unfinished', 'preview', 'upsert', { domain: 'Domain', name: 'Name' }))).status, 400);
    const invalidUtf8 = new FormData(); invalidUtf8.set('action', 'preview'); invalidUtf8.set('type', 'companies'); invalidUtf8.set('mode', 'upsert'); invalidUtf8.set('mapping', JSON.stringify({ domain: 'Domain', name: 'Name' })); invalidUtf8.set('file', new File([new Uint8Array([0xff, 0xfe])], 'bad.csv'));
    assert.equal((await csvPost(new Request(`${origin}/api/csv`, { method: 'POST', headers: { origin, cookie: a.cookie, 'x-workspace-id': a.workspaceId }, body: invalidUtf8 }))).status, 400);
    const tooLarge = new FormData(); tooLarge.set('action', 'preview'); tooLarge.set('type', 'companies'); tooLarge.set('mode', 'upsert'); tooLarge.set('mapping', '{}'); tooLarge.set('file', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.csv'));
    assert.equal((await csvPost(new Request(`${origin}/api/csv`, { method: 'POST', headers: { origin, cookie: a.cookie, 'x-workspace-id': a.workspaceId }, body: tooLarge }))).status, 413);
    assert.equal((await csvPost(csvRequest(a, 'companies', 'Domain,Name\nexample.test,Changed', 'preview', 'upsert', { domain: 'Domain', name: 'Missing' }))).status, 400);
    await client.query('INSERT INTO companies (workspace_id,domain,name) VALUES ($1,$2,$3)', [a.workspaceId, 'example.test', 'Duplicate candidate']);
    const duplicate = await csvPost(csvRequest(a, 'companies', 'Domain,Name\nexample.test,Changed', 'preview', 'upsert', { domain: 'Domain', name: 'Name' }));
    assert.equal((await duplicate.json()).outcomes[0].action, 'error');
    await client.query('DELETE FROM companies WHERE workspace_id=$1 AND domain=$2 AND id<>$3', [a.workspaceId, 'example.test', companyId]);
    const viewer = await register('csv-viewer');
    const grant = await authPost(new Request(`${origin}/api/auth`, { method: 'POST', headers: { origin, cookie: a.cookie, 'x-workspace-id': a.workspaceId, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'setMember', email: viewer.email, role: 'Viewer' }) }));
    assert.equal(grant.status, 200);
    const viewerAccount = { cookie: viewer.cookie, workspaceId: a.workspaceId };
    assert.equal((await csvPost(csvRequest(viewerAccount, 'companies', 'Domain,Name\nnew.test,New', 'import', 'upsert', { domain: 'Domain', name: 'Name' }))).status, 403);
    assert.equal((await csvGet(new Request(`${origin}/api/csv?type=companies`, { headers: { cookie: viewer.cookie, 'x-workspace-id': a.workspaceId } }))).status, 200);
    await notesRegression(a, b, viewer, companyId);
    console.log('CSV checks passed: mapping, malformed and invalid rows, duplicate identities, formula safety, retries, workspace isolation, and Viewer denial.');
  } finally {
    for (const table of ['crm_record_lifecycle_events', 'record_changes', 'tasks', 'notes', 'deals', 'people', 'companies']) if (workspaces.length) await client.query(`DELETE FROM ${table} WHERE workspace_id = ANY($1::uuid[])`, [workspaces]);
    if (workspaces.length) { await client.query('DELETE FROM crm_memberships WHERE workspace_id = ANY($1::uuid[])', [workspaces]); await client.query('DELETE FROM crm_workspaces WHERE id = ANY($1::uuid[])', [workspaces]); }
    if (users.length) { await client.query('DELETE FROM crm_sessions WHERE user_id = ANY($1::uuid[])', [users]); await client.query('DELETE FROM crm_users WHERE id = ANY($1::uuid[])', [users]); }
    await client.end();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
