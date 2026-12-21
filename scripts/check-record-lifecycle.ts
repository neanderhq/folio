import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { POST as authPost, GET as authGet } from './support/auth-fixture';
import { POST as crmPost, GET as crmGet, PATCH as crmPatch } from '../app/api/crm/route';
import { POST as listsPost, GET as listsGet, PATCH as listsPatch } from '../app/api/lists/route';
import { POST as lifePost, GET as lifeGet, DELETE as lifeDelete } from '../app/api/records/lifecycle/route';
import { GET as dealHistoryGet } from '../app/api/deals/history/route';
import { DEAL_HISTORY_PAGE_SIZE, dealHistoryPageQuery, type DealHistoryCursor } from '../server/deal-history';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const client = new Client({ connectionString: process.env.DATABASE_URL });
const origin = process.env.FOLIO_APP_URL || 'http://localhost';
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const users: string[] = [], workspaces: string[] = [];
type Account = { cookie: string; workspaceId: string; id: string; email: string };
async function call(handler: (request: Request) => Promise<Response>, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', account?: Account, body?: object, query = '') {
  const path = handler === authPost || handler === authGet ? '/api/auth' : handler === crmPost || handler === crmGet || handler === crmPatch ? '/api/crm' : handler === listsPost || handler === listsGet || handler === listsPatch ? '/api/lists' : handler === dealHistoryGet ? '/api/deals/history' : '/api/records/lifecycle';
  const response = await handler(new Request(`${origin}${path}${query}`, { method, headers: { ...(method !== 'GET' ? { origin, 'content-type': 'application/json' } : {}), ...(account ? { cookie: account.cookie, 'x-workspace-id': account.workspaceId } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: response.status, data: await response.json() as Record<string, any> };
}
async function register(label: string): Promise<Account> {
  const email = `${label}-${stamp}@example.test`;
  assert.equal((await call(authPost, 'POST', undefined, { action: 'register', email, password: 'strong test password 123', workspaceName: label })).status, 201);
  const raw = await authPost(new Request(`${origin}/api/auth`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'login', email, password: 'strong test password 123' }) }));
  assert.equal(raw.status, 200);
  const cookie = raw.headers.get('set-cookie')!.split(';')[0];
  const me = await call(authGet, 'GET', { cookie, workspaceId: '', id: '', email });
  const id = me.data.user.id, workspaceId = me.data.workspaces[0].id;
  users.push(id); workspaces.push(workspaceId);
  return { cookie, workspaceId, id, email };
}
const makeCompany = async (a: Account, name: string, domain?: string) => {
  const row = await call(crmPost, 'POST', a, { type: 'company', name, domain }); assert.equal(row.status, 201, JSON.stringify(row.data)); return row.data;
};
const makePerson = async (a: Account, name: string, companyId: number, email?: string) => {
  const row = await call(crmPost, 'POST', a, { type: 'person', name, companyId, email }); assert.equal(row.status, 201, JSON.stringify(row.data)); return row.data;
};
const makeDeal = async (a: Account, name: string, companyId: number, personId: number) => {
  const row = await call(crmPost, 'POST', a, { type: 'deal', name, companyId, personId, stage: 'Lead', owner: 'Tester', currency: 'USD', valueCents: 100 }); assert.equal(row.status, 201, JSON.stringify(row.data)); return row.data;
};
const resolutions = (preview: Record<string, any>, choices: Record<string, 'source' | 'target'> = {}) => Object.fromEntries(preview.conflicts.map((conflict: any) => [conflict.key, choices[conflict.key] || 'target']));
type QueryPlan = {
  'Index Name'?: string;
  'Index Cond'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  Plans?: QueryPlan[];
};

async function historyIndexRows(workspaceId: string, dealId: number, cursor: DealHistoryCursor) {
  const { rows: [result] } = await drizzle(client).execute<{ 'QUERY PLAN': [{ Plan: QueryPlan }] }>(
    sql`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${dealHistoryPageQuery(workspaceId, dealId, cursor)}`,
  );
  const plan = result['QUERY PLAN'][0].Plan;
  const nodes = [plan];
  for (const node of nodes) nodes.push(...(node.Plans ?? []));
  const scan = nodes.find(node => node['Index Name'] === 'deal_stage_events_history_page_idx');
  assert.ok(scan, 'The same query used by GET must seek the merged history index');
  assert.match(scan['Index Cond'] ?? '', /workspace_id =/);
  assert.match(scan['Index Cond'] ?? '', /COALESCE\(history_target_id, deal_id\) =/);
  assert.match(scan['Index Cond'] ?? '', /ROW\(changed_at, id\) >/);
  assert.equal(scan['Actual Loops'], 1);
  assert.equal(scan['Rows Removed by Filter'] ?? 0, 0);
  assert.equal(scan['Actual Rows'], DEAL_HISTORY_PAGE_SIZE + 1);
  return scan['Actual Rows'];
}

async function checkDealHistoryPages(owner: Account, outsider: Account, targetId: number, sourceId: number, ancestorId: number, unrelatedTargetId: number) {
  const lineage = [targetId, sourceId, ancestorId];
  const history = (cursor?: string) => call(dealHistoryGet, 'GET', owner, undefined,
    `?${new URLSearchParams({ dealId: String(targetId), ...(cursor === undefined ? {} : { cursor }) })}`);

  // Bulk-load historical aliases as they would appear after earlier merges.
  const { rows: aliases } = await client.query<{ deal_id: number }>(`
    WITH unrelated AS (
      INSERT INTO deals (workspace_id, name, company_id, person_id, owner, pipeline_id, deleted_at, merged_into_id)
      SELECT d.workspace_id, 'Fictional merged deal ' || n, d.company_id, d.person_id,
             d.owner, d.pipeline_id, now(), d.id
      FROM deals d CROSS JOIN generate_series(1, 270) n
      WHERE d.id = $1 AND d.workspace_id = $2
      RETURNING id
    ), audit AS (
      INSERT INTO crm_record_lifecycle_events (workspace_id, actor_id, record_type, record_id, action, details)
      SELECT $2, $3, 'deal', id, 'merge', jsonb_build_object('targetId', $1::integer) FROM unrelated
    )
    INSERT INTO deal_stage_events (workspace_id, deal_id, history_target_id, to_stage, changed_at)
    SELECT $2, id, $1, 'Lead', '2025-01-02T00:00:00.123456Z' FROM unrelated
    RETURNING deal_id
  `, [unrelatedTargetId, owner.workspaceId, owner.id]);

  await client.query(`UPDATE deal_stage_events SET changed_at = '2025-01-01T00:00:00Z'
    WHERE workspace_id = $1 AND deal_id = ANY($2::integer[])`, [owner.workspaceId, lineage]);
  await client.query(`
    INSERT INTO deal_stage_events (workspace_id, deal_id, history_target_id, from_stage, to_stage, changed_at)
    SELECT $1, ids[(n % 3) + 1], CASE WHEN n % 3 <> 0 THEN $3::integer END, 'Lead', 'Proposal',
      '2025-01-02T00:00:00.123456Z'::timestamptz
        + CASE WHEN n % 5 = 0 THEN interval '1 microsecond' ELSE interval '0' END
    FROM generate_series(1, 120) n CROSS JOIN (SELECT $2::integer[] AS ids) input
  `, [owner.workspaceId, lineage, targetId]);

  const planCursor = { changedAt: '2025-01-01T00:00:00.000000Z', id: 1 };
  await client.query('ANALYZE deal_stage_events');
  const before = await historyIndexRows(owner.workspaceId, targetId, planCursor);
  // Add history to already unrelated merged deals without changing the sized page.
  const { rows: extra } = await client.query<{ id: number }>(`
    INSERT INTO deal_stage_events (workspace_id, deal_id, history_target_id, from_stage, to_stage, changed_at)
    SELECT $1, alias.id, $2, 'Lead', 'Proposal', '2025-01-02T00:00:00.123456Z'
    FROM unnest($3::integer[]) alias(id) CROSS JOIN generate_series(1, 10)
    RETURNING id
  `, [owner.workspaceId, unrelatedTargetId, aliases.map(row => row.deal_id)]);
  await client.query('ANALYZE deal_stage_events');
  assert.equal(await historyIndexRows(owner.workspaceId, targetId, planCursor), before);
  await client.query('DELETE FROM deal_stage_events WHERE id = ANY($1::integer[])', [extra.map(row => row.id)]);

  async function assertPages(dealIds: number[]) {
    const { rows: expected } = await client.query<{ id: number; deal_id: number }>(`
      SELECT id, deal_id FROM deal_stage_events WHERE workspace_id = $1 AND deal_id = ANY($2::integer[])
      ORDER BY changed_at, id
    `, [owner.workspaceId, dealIds]);
    let cursor: string | undefined;
    for (let offset = 0; offset < expected.length; offset += DEAL_HISTORY_PAGE_SIZE) {
      const result = await history(cursor);
      assert.equal(result.status, 200);
      assert.equal(result.data.historyIncomplete, false);
      for (const event of [...result.data.events, ...result.data.mergedEvents]) {
        assert.match(event.changedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      }
      const page = expected.slice(offset, offset + DEAL_HISTORY_PAGE_SIZE);
      assert.deepEqual(result.data.events.map((event: { id: number }) => event.id),
        page.filter(row => row.deal_id === targetId).map(row => row.id));
      assert.deepEqual(result.data.mergedEvents.map((event: { id: number }) => event.id),
        page.filter(row => row.deal_id !== targetId).map(row => row.id));
      const next = result.data.nextCursor;
      if (offset + DEAL_HISTORY_PAGE_SIZE < expected.length) {
        assert.equal(typeof next, 'string');
        assert.notEqual(next, cursor);
        cursor = next;
      } else {
        assert.equal(next, null);
      }
    }
    assert.ok(cursor);
    return cursor;
  }

  const cursor = await assertPages(lineage);
  const outsiderQuery = new URLSearchParams({ dealId: String(targetId), cursor });
  assert.equal((await call(dealHistoryGet, 'GET', outsider, undefined, `?${outsiderQuery}`)).status, 404);
  for (const invalid of ['', 'bad-cursor', '2025-02-30T00:00:00.000000Z,1', '2025-01-01T00:00:00.000000Z,2147483648']) {
    assert.equal((await history(invalid)).status, 400);
  }

  const merge = { type: 'deal', sourceId: unrelatedTargetId, targetId };
  const preview = await call(lifePost, 'POST', owner, { action: 'previewMerge', ...merge });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal((await call(lifePost, 'POST', owner, {
    action: 'merge', ...merge, snapshot: preview.data.snapshot, resolutions: resolutions(preview.data),
  })).status, 200);
  const largeCursor = await assertPages([...lineage, unrelatedTargetId, ...aliases.map(row => row.deal_id)]);

  await client.query(`
    UPDATE deal_stage_events SET from_stage = 'Lead' WHERE id = (
      SELECT id FROM deal_stage_events WHERE workspace_id = $1 AND deal_id = $2 ORDER BY changed_at, id LIMIT 1
    )
  `, [owner.workspaceId, targetId]);
  const legacyPage = await history(largeCursor);
  assert.equal(legacyPage.status, 200);
  assert.equal(legacyPage.data.historyIncomplete, true);
  console.log('Deal history checks passed: capped pages, timestamp and ID ordering, large transitive merge history, and scoped PostgreSQL index scans.');
}

async function main() {
  await client.connect();
  try {
    const owner = await register('lifecycle-owner'), memberHome = await register('lifecycle-member'), outsider = await register('lifecycle-outsider');
    assert.equal((await call(authPost, 'POST', owner, { action: 'setMember', email: memberHome.email, role: 'Member' })).status, 200);
    const member = { ...memberHome, workspaceId: owner.workspaceId };
    const viewerHome = await register('lifecycle-viewer');
    assert.equal((await call(authPost, 'POST', owner, { action: 'setMember', email: viewerHome.email, role: 'Viewer' })).status, 200);
    const viewer = { ...viewerHome, workspaceId: owner.workspaceId };
    const source = await makeCompany(owner, 'Source Company', `source-${stamp}.example.test`);
    const target = await makeCompany(owner, 'Target Company', `target-${stamp}.example.test`);
    const sourcePerson = await makePerson(owner, 'Source Person', source.id, `source-${stamp}@example.test`);
    const targetPerson = await makePerson(owner, 'Target Person', target.id, `target-${stamp}@example.test`);
    const sourceDeal = await makeDeal(owner, 'Source Deal', source.id, sourcePerson.id);
    const targetDeal = await makeDeal(owner, 'Target Deal', target.id, targetPerson.id);
    const intake = await call(crmPost, 'POST', owner, {
      type: 'intake', preparedBy: owner.id, requestId: randomUUID(), name: 'Fictional owned reminder',
      companyId: target.id, personId: targetPerson.id, assigneeId: member.id, dueDate: '2027-03-05',
    });
    assert.equal(intake.status, 201, JSON.stringify(intake.data));
    const intakeDeal = (await call(crmGet, 'GET', member)).data.deals.find((deal: any) => deal.id === intake.data.dealId);
    assert.ok(intakeDeal);
    assert.ok((await call(crmGet, 'GET', member)).data.tasks.some((task: any) => task.id === intake.data.taskId && task.assigneeId === member.id));
    const intakeRecord = { type: 'deal', id: intakeDeal.id, version: intakeDeal.version };
    const colleague = { ...(await register('lifecycle-colleague')), workspaceId: owner.workspaceId };
    assert.equal((await call(authPost, 'POST', owner, { action: 'setMember', email: colleague.email, role: 'Member' })).status, 200);
    assert.equal((await call(lifeDelete, 'DELETE', colleague, intakeRecord)).status, 403);
    assert.ok((await call(crmGet, 'GET', member)).data.tasks.some((task: any) => task.id === intake.data.taskId));
    assert.equal((await call(lifeDelete, 'DELETE', member, intakeRecord)).status, 200);
    assert.ok(!(await call(crmGet, 'GET', member)).data.tasks.some((task: any) => task.id === intake.data.taskId));

    const note = await call(crmPost, 'POST', owner, { type: 'note', targetType: 'company', targetId: source.id, body: 'Keep this note' }); assert.equal(note.status, 201);
    const task = await call(crmPost, 'POST', owner, { type: 'task', targetType: 'company', targetId: source.id, title: 'Keep this task' }); assert.equal(task.status, 201);
    const shared = await call(listsPost, 'POST', owner, { action: 'create', name: 'Shared workflow', objectType: 'company', visibility: 'shared' }); assert.equal(shared.status, 201);
    const privateList = await call(listsPost, 'POST', member, { action: 'create', name: 'Secret internal list', objectType: 'company', visibility: 'private' }); assert.equal(privateList.status, 201);
    for (const recordId of [source.id, target.id]) assert.equal((await call(listsPost, 'POST', owner, { action: 'addEntry', listId: shared.data.list.id, recordId })).status, 201);
    const sharedBefore = await call(listsGet, 'GET', owner, undefined, `?listId=${shared.data.list.id}`);
    const sourceEntry = sharedBefore.data.entries.find((entry: any) => entry.recordId === source.id);
    const targetEntry = sharedBefore.data.entries.find((entry: any) => entry.recordId === target.id);
    assert.equal((await call(listsPatch, 'PATCH', owner, { listId: shared.data.list.id, entryId: sourceEntry.id, stage: 'In progress', note: 'Keep source workflow' })).status, 200);
    assert.equal((await call(listsPatch, 'PATCH', owner, { listId: shared.data.list.id, entryId: targetEntry.id, stage: 'Done', note: 'Target workflow' })).status, 200);
    assert.equal((await call(listsPost, 'POST', member, { action: 'addEntry', listId: privateList.data.list.id, recordId: source.id })).status, 201);
    assert.equal((await call(listsGet, 'GET', owner, undefined, `?listId=${privateList.data.list.id}`)).status, 404);
    const ownLists = await call(listsGet, 'GET', owner);
    assert.ok(!ownLists.data.lists.some((list: any) => list.name === 'Secret internal list'));
    const deniedPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id });
    assert.equal(deniedPreview.status, 403); assert.ok(!JSON.stringify(deniedPreview.data).includes('Secret internal list'));
    assert.equal((await call(lifePost, 'POST', viewer, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id })).status, 403);
    assert.equal((await call(lifeDelete, 'DELETE', viewer, { type: 'deal', id: sourceDeal.id, version: sourceDeal.version })).status, 403);
    assert.equal((await call(lifeGet, 'GET', viewer, undefined, '?action=trash')).status, 403);
    assert.equal((await call(lifePost, 'POST', outsider, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id })).status, 404);
    assert.equal((await call(lifeGet, 'GET', outsider, undefined, `?action=resolve&type=company&id=${source.id}`)).status, 404);
    assert.equal((await call(listsPost, 'POST', member, { action: 'grant', listId: privateList.data.list.id, email: owner.email, access: 'Editor' })).status, 200);
    let companyPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id }); assert.equal(companyPreview.status, 200, JSON.stringify(companyPreview.data));
    assert.ok(companyPreview.data.conflicts.some((conflict: any) => conflict.key === 'domain'));
    assert.ok(companyPreview.data.conflicts.some((conflict: any) => conflict.key === `list:${shared.data.list.id}`));
    assert.equal(companyPreview.data.links.people, 1); assert.equal(companyPreview.data.links.deals, 1);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'company', sourceId: source.id, targetId: target.id, snapshot: companyPreview.data.snapshot, resolutions: {} })).status, 400);
    assert.equal((await call(listsPatch, 'PATCH', owner, { listId: shared.data.list.id, entryId: targetEntry.id, stage: 'Done', note: 'Updated after preview' })).status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'company', sourceId: source.id, targetId: target.id, snapshot: companyPreview.data.snapshot, resolutions: resolutions(companyPreview.data) })).status, 409);
    companyPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id }); assert.equal(companyPreview.status, 200);
    const lateNote = await call(crmPost, 'POST', owner, { type: 'note', targetType: 'company', targetId: source.id, body: 'Added after preview' }); assert.equal(lateNote.status, 201);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'company', sourceId: source.id, targetId: target.id, snapshot: companyPreview.data.snapshot, resolutions: resolutions(companyPreview.data) })).status, 409);
    companyPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id }); assert.equal(companyPreview.status, 200);
    const lateTask = await call(crmPost, 'POST', owner, { type: 'task', targetType: 'company', targetId: source.id, title: 'Added after preview' }); assert.equal(lateTask.status, 201);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'company', sourceId: source.id, targetId: target.id, snapshot: companyPreview.data.snapshot, resolutions: resolutions(companyPreview.data) })).status, 409);
    companyPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'company', sourceId: source.id, targetId: target.id }); assert.equal(companyPreview.status, 200);
    const companyMerge = await call(lifePost, 'POST', owner, { action: 'merge', type: 'company', sourceId: source.id, targetId: target.id, snapshot: companyPreview.data.snapshot, resolutions: resolutions(companyPreview.data, { [`list:${shared.data.list.id}`]: 'source' }) }); assert.equal(companyMerge.status, 200, JSON.stringify(companyMerge.data));
    const afterCompany = await call(crmGet, 'GET', owner);
    assert.ok(!afterCompany.data.companies.some((c: any) => c.id === source.id));
    assert.equal(afterCompany.data.people.find((p: any) => p.id === sourcePerson.id).companyId, target.id);
    assert.equal(afterCompany.data.deals.find((d: any) => d.id === sourceDeal.id).companyId, target.id);
    assert.equal(afterCompany.data.notes.find((n: any) => n.id === note.data.id).targetId, target.id);
    assert.equal(afterCompany.data.tasks.find((t: any) => t.id === task.data.id).targetId, target.id);
    assert.equal(afterCompany.data.notes.find((n: any) => n.id === lateNote.data.id).targetId, target.id);
    assert.equal(afterCompany.data.tasks.find((t: any) => t.id === lateTask.data.id).targetId, target.id);
    const mergedLink = await call(lifeGet, 'GET', owner, undefined, `?action=resolve&type=company&id=${source.id}`);
    assert.equal(mergedLink.data.id, target.id); assert.equal(mergedLink.data.redirected, true);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'company', id: source.id, version: source.version + 1 })).status, 404);
    const sharedAfter = await call(listsGet, 'GET', owner, undefined, `?listId=${shared.data.list.id}`);
    assert.equal(sharedAfter.data.entries.filter((e: any) => e.recordId === target.id).length, 1);
    assert.equal(sharedAfter.data.entries.find((e: any) => e.recordId === target.id).note, 'Keep source workflow');
    const privateAfter = await call(listsGet, 'GET', member, undefined, `?listId=${privateList.data.list.id}`);
    assert.ok(privateAfter.data.entries.some((e: any) => e.recordId === target.id));
    const personPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'person', sourceId: sourcePerson.id, targetId: targetPerson.id }); assert.equal(personPreview.status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'person', sourceId: sourcePerson.id, targetId: targetPerson.id, snapshot: personPreview.data.snapshot, resolutions: resolutions(personPreview.data) })).status, 200);
    assert.equal((await call(crmGet, 'GET', owner)).data.deals.find((d: any) => d.id === sourceDeal.id).personId, targetPerson.id);
    const otherCompany = await makeCompany(owner, 'Other Company');
    const otherPerson = await makePerson(owner, 'Other Person', otherCompany.id);
    const survivorDeal = await makeDeal(owner, 'Survivor Deal', target.id, targetPerson.id);
    const unsafePreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'person', sourceId: otherPerson.id, targetId: targetPerson.id }); assert.equal(unsafePreview.status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'person', sourceId: otherPerson.id, targetId: targetPerson.id, snapshot: unsafePreview.data.snapshot, resolutions: resolutions(unsafePreview.data, { companyId: 'source' }) })).status, 409);
    const afterRejectedMerge = await call(crmGet, 'GET', owner);
    assert.equal(afterRejectedMerge.data.deals.find((d: any) => d.id === survivorDeal.id).companyId, target.id);
    assert.equal(afterRejectedMerge.data.people.find((p: any) => p.id === targetPerson.id).companyId, target.id);
    const ancestorDeal = await makeDeal(owner, 'Earlier merged deal', target.id, targetPerson.id);
    const ancestorPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'deal', sourceId: ancestorDeal.id, targetId: sourceDeal.id });
    assert.equal(ancestorPreview.status, 200, JSON.stringify(ancestorPreview.data));
    assert.equal((await call(lifePost, 'POST', owner, {
      action: 'merge', type: 'deal', sourceId: ancestorDeal.id, targetId: sourceDeal.id,
      snapshot: ancestorPreview.data.snapshot, resolutions: resolutions(ancestorPreview.data),
    })).status, 200);
    const dealPreview = await call(lifePost, 'POST', owner, { action: 'previewMerge', type: 'deal', sourceId: sourceDeal.id, targetId: targetDeal.id }); assert.equal(dealPreview.status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'merge', type: 'deal', sourceId: sourceDeal.id, targetId: targetDeal.id, snapshot: dealPreview.data.snapshot, resolutions: resolutions(dealPreview.data) })).status, 200);
    assert.equal((await call(lifeGet, 'GET', owner, undefined, `?action=resolve&type=deal&id=${sourceDeal.id}`)).data.id, targetDeal.id);
    const stageHistory = await call(dealHistoryGet, 'GET', owner, undefined, `?dealId=${targetDeal.id}`);
    assert.equal(stageHistory.status, 200); assert.ok(stageHistory.data.mergedEvents.some((event: any) => event.dealId === sourceDeal.id));
    assert.ok(stageHistory.data.mergedEvents.some((event: any) => event.dealId === ancestorDeal.id));
    const history = await call(lifeGet, 'GET', owner, undefined, `?action=history&type=deal&id=${targetDeal.id}`);
    assert.equal(history.status, 200); assert.ok(history.data.events.some((event: any) => event.action === 'merge' && event.recordId === sourceDeal.id));
    const dealList = await call(listsPost, 'POST', owner, { action: 'create', name: 'Recoverable pipeline', objectType: 'deal', visibility: 'shared' }); assert.equal(dealList.status, 201);
    assert.equal((await call(listsPost, 'POST', owner, { action: 'addEntry', listId: dealList.data.list.id, recordId: targetDeal.id })).status, 201);
    const dealNote = await call(crmPost, 'POST', owner, { type: 'note', targetType: 'deal', targetId: targetDeal.id, body: 'Stay attached during restore' }); assert.equal(dealNote.status, 201);
    const dealTask = await call(crmPost, 'POST', owner, { type: 'task', targetType: 'deal', targetId: targetDeal.id, title: 'Stay assigned during restore' }); assert.equal(dealTask.status, 201);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'deal', id: targetDeal.id, version: targetDeal.version + 1 })).status, 200);
    const hiddenDeal = await call(crmGet, 'GET', owner);
    assert.ok(!hiddenDeal.data.deals.some((d: any) => d.id === targetDeal.id));
    assert.ok(!hiddenDeal.data.notes.some((n: any) => n.id === dealNote.data.id));
    assert.ok(!hiddenDeal.data.tasks.some((t: any) => t.id === dealTask.data.id));
    assert.equal((await call(listsGet, 'GET', owner, undefined, `?listId=${dealList.data.list.id}`)).data.entries.length, 0);
    assert.equal((await call(lifeGet, 'GET', owner, undefined, `?action=resolve&type=deal&id=${targetDeal.id}`)).status, 404);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'deal', id: targetDeal.id, version: targetDeal.version + 2 })).status, 200);
    assert.ok((await call(crmGet, 'GET', owner)).data.tasks.some((t: any) => t.id === dealTask.data.id));
    assert.equal((await call(listsGet, 'GET', owner, undefined, `?listId=${dealList.data.list.id}`)).data.entries.length, 1);
    const personToRestore = await makePerson(owner, 'Recoverable Person', target.id, `recover-${stamp}@example.test`);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'person', id: personToRestore.id, version: personToRestore.version })).status, 200);
    const personCollision = await makePerson(owner, 'New Person', target.id, `recover-${stamp}@example.test`);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'person', id: personToRestore.id, version: personToRestore.version + 1 })).status, 409);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'person', id: personCollision.id, version: personCollision.version })).status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'person', id: personToRestore.id, version: personToRestore.version + 1 })).status, 200);
    const disposable = await makeCompany(owner, 'Recoverable', `reclaim-${stamp}.example.test`);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'company', id: disposable.id, version: disposable.version })).status, 200);
    assert.equal((await call(lifePost, 'POST', viewer, { action: 'restore', type: 'company', id: disposable.id, version: disposable.version + 1 })).status, 403);
    assert.equal((await call(lifePost, 'POST', outsider, { action: 'restore', type: 'company', id: disposable.id, version: disposable.version + 1 })).status, 404);
    assert.ok(!(await call(crmGet, 'GET', owner)).data.companies.some((c: any) => c.id === disposable.id));
    assert.ok((await call(lifeGet, 'GET', owner, undefined, '?action=trash')).data.records.some((r: any) => r.id === disposable.id && r.type === 'company'));
    const collision = await makeCompany(owner, 'New owner of domain', `reclaim-${stamp}.example.test`);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'company', id: disposable.id, version: disposable.version + 1 })).status, 409);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'company', id: collision.id, version: collision.version })).status, 200);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'company', id: disposable.id, version: disposable.version + 1 })).status, 200);
    const expired = await makeCompany(owner, 'Expired restore', `expired-${stamp}.example.test`);
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'company', id: expired.id, version: expired.version })).status, 200);
    await client.query("UPDATE companies SET deleted_at = now() - interval '31 days' WHERE id = $1 AND workspace_id = $2", [expired.id, owner.workspaceId]);
    assert.equal((await call(lifePost, 'POST', owner, { action: 'restore', type: 'company', id: expired.id, version: expired.version + 1 })).status, 410);
    assert.ok(!(await call(lifeGet, 'GET', owner, undefined, '?action=trash')).data.records.some((r: any) => r.id === expired.id && r.type === 'company'));
    assert.equal((await call(lifeDelete, 'DELETE', owner, { type: 'company', id: target.id, version: target.version + 1 })).status, 409); // linked active people and deals
    for (const mode of ['create', 'reassign'] as const) {
      const deleting = await makeCompany(owner, `Race target ${mode}`);
      const stable = mode === 'reassign' ? await makeCompany(owner, 'Race stable company') : null;
      const moving = stable ? await makePerson(owner, 'Moving person', stable.id) : null;
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), 73921)', [owner.workspaceId]);
      const deletion = call(lifeDelete, 'DELETE', owner, { type: 'company', id: deleting.id, version: deleting.version });
      const personWrite = mode === 'create'
        ? call(crmPost, 'POST', owner, { type: 'person', name: 'Racing person', companyId: deleting.id })
        : call(crmPatch, 'PATCH', owner, { type: 'person', id: moving!.id, version: moving!.version, companyId: deleting.id });
      await new Promise(resolve => setTimeout(resolve, 50));
      await client.query('COMMIT');
      const [deleted, written] = await Promise.all([deletion, personWrite]);
      assert.ok([200, 409].includes(deleted.status), JSON.stringify(deleted));
      assert.ok([200, 201, 404, 409].includes(written.status), JSON.stringify(written));
      assert.ok(deleted.status === 409 || [404, 409].includes(written.status), `Both deletion and ${mode} succeeded`);
      const orphan = await client.query('SELECT p.id FROM people p JOIN companies c ON c.id = p.company_id WHERE p.workspace_id = $1 AND p.deleted_at IS NULL AND c.deleted_at IS NOT NULL', [owner.workspaceId]);
      assert.equal(orphan.rowCount, 0, `Active person under deleted company after ${mode} race`);
    }
    const events = await client.query('SELECT action FROM crm_record_lifecycle_events WHERE workspace_id = $1', [owner.workspaceId]);
    assert.ok(events.rows.some(row => row.action === 'merge')); assert.ok(events.rows.some(row => row.action === 'restore'));
    await checkDealHistoryPages(owner, outsider, targetDeal.id, sourceDeal.id, ancestorDeal.id, survivorDeal.id);
    console.log('Record lifecycle checks passed: merges, survivor-deal protection, late note/task previews, concurrent Company deletion and Person writes, lists, access, restore, audit, stage history and redirects.');
  } finally {
    await client.query('DELETE FROM crm_record_lifecycle_events WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_custom_values WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_custom_fields WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_list_entries WHERE list_id IN (SELECT id FROM crm_lists WHERE workspace_id = ANY($1::uuid[]))', [workspaces]);
    await client.query('DELETE FROM crm_list_views WHERE list_id IN (SELECT id FROM crm_lists WHERE workspace_id = ANY($1::uuid[]))', [workspaces]);
    await client.query('DELETE FROM crm_list_grants WHERE list_id IN (SELECT id FROM crm_lists WHERE workspace_id = ANY($1::uuid[]))', [workspaces]);
    await client.query('DELETE FROM crm_lists WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    for (const table of ['crm_notifications', 'crm_lead_intakes', 'record_changes', 'deal_stage_events', 'tasks', 'notes', 'deals', 'people', 'companies']) await client.query(`DELETE FROM ${table} WHERE workspace_id = ANY($1::uuid[])`, [workspaces]);
    await client.query('DELETE FROM crm_memberships WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_workspaces WHERE id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_sessions WHERE user_id = ANY($1::uuid[])', [users]);
    await client.query('DELETE FROM crm_users WHERE id = ANY($1::uuid[])', [users]);
    await client.end();
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
