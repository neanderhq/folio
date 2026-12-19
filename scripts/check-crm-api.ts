import assert from 'node:assert/strict';
import { Client } from 'pg';
import { GET as crmGet, POST as crmPost, PATCH as crmPatch, DELETE as crmDelete } from '../app/api/crm/route';
import { POST as salesTeamsPost } from '../app/api/sales-teams/route';
import { GET as followupsGet, POST as followupsPost } from '../app/api/followups/route';
import { GET as listsGet, POST as listsPost, PATCH as listsPatch, DELETE as listsDelete } from '../app/api/lists/route';
import { GET as lifecycleGet, POST as lifecyclePost, DELETE as lifecycleDelete } from '../app/api/records/lifecycle/route';
import { GET as historyGet } from '../app/api/deals/history/route';
import { GET as rosterGet, POST as rosterPost } from '../app/api/intake-territories/route';
import { GET as authGet, POST as authPost } from './support/auth-fixture';
import { GET as productivityGet } from '../app/api/productivity/route';
import { GET as reportsGet } from '../app/api/reports/route';
import { GET as csvGet } from '../app/api/csv/route';
import { randomUUID } from 'node:crypto';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const client = new Client({ connectionString: process.env.DATABASE_URL });
const origin = process.env.FOLIO_APP_URL || 'http://localhost';
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
async function call(handler: (request: Request) => Promise<Response>, method: Method, body?: object, cookie = '', workspaceId = '', query = '') {
  const headers: Record<string,string> = { ...(body ? { origin, 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}) };
  const response = await handler(new Request(`${origin}/api/${handler === authGet || handler === authPost ? 'auth' : 'crm'}${query}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { response, data: await response.json() as Record<string,any> };
}
async function main() {
await client.connect();
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const emails = [`owner-${suffix}@example.test`, `viewer-${suffix}@example.test`];
const users: string[] = [], workspaces: string[] = [], companyIds: number[] = [];
try {
  assert.equal((await call(crmGet, 'GET')).response.status, 401);
  assert.equal((await call(crmPost, 'POST', { type: 'company', name: 'Anonymous' })).response.status, 401);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'task', id: 1, done: true })).response.status, 401);
  assert.equal((await call(crmDelete, 'DELETE', { type: 'task', id: 1 })).response.status, 401);
  const register = async (email: string, name: string) => {
    const r = await call(authPost, 'POST', { action: 'register', email, password: 'a strong test password 123', workspaceName: name });
    assert.equal(r.response.status, 201);
    const cookie = r.response.headers.get('set-cookie')!.split(';')[0];
    const me = await call(authGet, 'GET', undefined, cookie);
    assert.equal(me.response.status, 200);
    users.push(me.data.user.id); workspaces.push(me.data.workspaces[0].id);
    return { cookie, workspaceId: me.data.workspaces[0].id };
  };
  const owner = await register(emails[0], 'Owner workspace');
  const viewer = await register(emails[1], 'Other workspace');
  assert.equal((await call(authPost, 'POST', { action: 'login', email: emails[0], password: 'wrong password' })).response.status, 401);
  const login = await call(authPost, 'POST', { action: 'login', email: emails[0], password: 'a strong test password 123' });
  assert.equal(login.response.status, 200);
  const loginCookie = login.response.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await call(authGet, 'GET', undefined, loginCookie)).response.status, 200);
  const newWorkspace = await call(crmGet, 'GET', undefined, owner.cookie, owner.workspaceId);
  assert.equal(newWorkspace.response.status, 200); assert.equal(newWorkspace.data.companies.length, 0);
  const company = await call(crmPost, 'POST', { type: 'company', name: 'Isolated company' }, owner.cookie, owner.workspaceId);
  assert.equal(company.response.status, 201); companyIds.push(company.data.id);
  assert.equal((await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).response.status, 404);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'deal', id: company.data.id, stage: 'Won' }, viewer.cookie, owner.workspaceId)).response.status, 404);
  const ownData = await call(crmGet, 'GET', undefined, viewer.cookie, viewer.workspaceId);
  assert.equal(ownData.response.status, 200); assert.equal(ownData.data.companies.length, 0);
  const grant = await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Viewer' }, owner.cookie, owner.workspaceId);
  assert.equal(grant.response.status, 200);
  const visible = await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId);
  assert.equal(visible.response.status, 200); assert.equal(visible.data.companies[0].id, company.data.id);
  assert.equal((await call(crmPost, 'POST', { type: 'company', name: 'Denied' }, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'task', id: 1, done: true }, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmDelete, 'DELETE', { type: 'task', id: 1 }, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(authPost, 'POST', { action: 'setMember', email: emails[0], role: 'Viewer' }, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmPost, 'POST', { type: 'person', name: 'Bad link', companyId: company.data.id }, viewer.cookie, viewer.workspaceId)).response.status, 409);
  assert.equal((await call(crmGet, 'GET', undefined, viewer.cookie, viewer.workspaceId)).data.people.length, 0);
  const memberGrant = await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Member' }, owner.cookie, owner.workspaceId);
  assert.equal(memberGrant.response.status, 200);
  const memberWrite = await call(crmPost, 'POST', { type: 'person', name: 'Member contact', companyId: company.data.id }, viewer.cookie, owner.workspaceId);
  assert.equal(memberWrite.response.status, 201);
  const deal = await call(crmPost, 'POST', { type: 'deal', name: 'Private opportunity', companyId: company.data.id, personId: memberWrite.data.id, stage: 'Lead', owner: 'Test', valueCents: 2500 }, owner.cookie, owner.workspaceId);
  assert.equal(deal.response.status, 201);
  const note = await call(crmPost, 'POST', { type: 'note', targetType: 'deal', targetId: deal.data.id, body: 'Test note' }, owner.cookie, owner.workspaceId);
  const task = await call(crmPost, 'POST', { type: 'task', targetType: 'deal', targetId: deal.data.id, title: 'Follow up' }, owner.cookie, owner.workspaceId);
  assert.equal(note.response.status, 201); assert.equal(task.response.status, 201);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'deal', id: deal.data.id, version: deal.data.version, stage: 'Proposal' }, owner.cookie, owner.workspaceId)).response.status, 200);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'task', id: task.data.id, version: task.data.version, done: true }, owner.cookie, owner.workspaceId)).response.status, 200);
  const records = await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId);
  assert.equal(records.data.deals[0].stage, 'Proposal'); assert.equal(records.data.tasks[0].done, true); assert.equal(records.data.notes[0].body, 'Test note');
  assert.equal((await call(crmDelete, 'DELETE', { type: 'note', id: note.data.id, version: note.data.version }, owner.cookie, owner.workspaceId)).response.status, 200);
  assert.equal((await call(crmDelete, 'DELETE', { type: 'task', id: task.data.id, version: task.data.version + 1 }, owner.cookie, owner.workspaceId)).response.status, 200);
  const saveTeam = (name: string, memberIds: string[]) =>
    call(salesTeamsPost, 'POST', { action: 'save', name, memberIds }, owner.cookie, owner.workspaceId);
  const memberTeam = await saveTeam('Fictional field team', [users[1]]);
  const otherTeam = await saveTeam('Fictional desk team', []);
  assert.equal(memberTeam.response.status, 201);
  assert.equal(otherTeam.response.status, 201);
  const assign = (teamId: string | null, version: number, cookie = owner.cookie, workspaceId = owner.workspaceId) =>
    call(salesTeamsPost, 'POST', { action: 'assign', dealId: deal.data.id, teamId, version }, cookie, workspaceId);
  const getMemberCrm = () => call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId);
  const teamTask = await call(crmPost, 'POST', {
    type: 'task', targetType: 'deal', targetId: deal.data.id, title: 'Team task', assigneeId: users[1],
  }, owner.cookie, owner.workspaceId);
  assert.equal(teamTask.response.status, 201);
  const scoped = await assign(memberTeam.data.id, deal.data.version + 1);
  assert.equal(scoped.response.status, 200);
  assert.equal((await assign(otherTeam.data.id, scoped.data.version, viewer.cookie)).response.status, 403);
  assert.equal((await assign(otherTeam.data.id, scoped.data.version, viewer.cookie, viewer.workspaceId)).response.status, 404);
  assert.deepEqual((await getMemberCrm()).data.deals.map((item: { id: number }) => item.id), [deal.data.id]);
  const adminView = await call(crmGet, 'GET', undefined, owner.cookie, owner.workspaceId);
  assert.deepEqual(adminView.data.readOnlyDealIds, [deal.data.id]);
  const edit = { type: 'deal', id: deal.data.id, owner: 'Fictional field representative', version: scoped.data.version };
  assert.equal((await call(crmPatch, 'PATCH', edit, owner.cookie, owner.workspaceId)).response.status, 404);
  const edited = await call(crmPatch, 'PATCH', edit, viewer.cookie, owner.workspaceId);
  assert.equal(edited.response.status, 200);
  const transferred = await assign(otherTeam.data.id, edited.data.version);
  assert.equal(transferred.response.status, 200);
  assert.deepEqual((await getMemberCrm()).data.deals, []);
  assert.deepEqual((await getMemberCrm()).data.tasks, []);
  assert.equal((await call(historyGet, 'GET', undefined, viewer.cookie, owner.workspaceId, `?dealId=${deal.data.id}`)).response.status, 404);
  assert.equal((await call(productivityGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).data.unreadCount, 0);
  assert.equal((await call(crmPatch, 'PATCH', { type: 'task', id: teamTask.data.id, version: 1, done: true }, viewer.cookie, owner.workspaceId)).response.status, 404);
  assert.equal((await assign(null, transferred.data.version)).response.status, 200);
  assert.deepEqual((await getMemberCrm()).data.deals.map((item: { id: number }) => item.id), [deal.data.id]);
  assert.equal((await call(crmDelete, 'DELETE', { type: 'task', id: teamTask.data.id, version: 1 }, owner.cookie, owner.workspaceId)).response.status, 200);
  console.log('Sales team scope passed: Admin read-only access, team writes, workspace boundaries, and linked access revoked on transfer.');
  const privateCompany = await call(crmPost, 'POST', { type: 'company', name: 'Other private company' }, viewer.cookie, viewer.workspaceId);
  assert.equal(privateCompany.response.status, 201);
  assert.equal((await call(crmPost, 'POST', { type: 'person', name: 'Cross workspace link', companyId: privateCompany.data.id }, owner.cookie, owner.workspaceId)).response.status, 409);
  assert.equal((await call(crmGet, 'GET', undefined, owner.cookie, owner.workspaceId)).data.people.length, 1);
  const noOrigin = await crmPost(new Request(`${origin}/api/crm`, { method: 'POST', headers: { cookie: owner.cookie, 'x-workspace-id': owner.workspaceId }, body: JSON.stringify({ type: 'company', name: 'No origin' }) }));
  assert.equal(noOrigin.status, 403);

  const intakeDetails = { type: 'intake', preparedBy: users[0], requestId: randomUUID(), name: 'Fictional clinic intake', assigneeId: users[1], dueDate: '2000-03-05' };
  const newRecords = { companyName: 'Fictional clinic', domain: 'fictional-clinic.example.test', personName: 'Fictional lead', email: 'lead@example.test' };
  const intake = { ...intakeDetails, ...newRecords };
  type IntakePayload = typeof intakeDetails & (typeof newRecords | { companyId: number; personId: number });
  const submit = (body: IntakePayload = intake) =>
    call(crmPost, 'POST', body, owner.cookie, owner.workspaceId);
  const read = (id: number) => call(crmGet, 'GET', undefined, owner.cookie, owner.workspaceId, `?intake=${id}`);
  assert.equal((await submit({ ...intake, preparedBy: users[1] })).response.status, 403);
  const [first, retry] = await Promise.all([submit(), submit()]);
  assert.deepEqual([first.response.status, retry.response.status].sort(), [200, 201]);
  assert.deepEqual(first.data, retry.data);
  assert.equal((await submit({ ...intake, name: 'Changed replay' })).response.status, 409);
  assert.equal((await submit({ ...intake, requestId: randomUUID(), companyName: 'Rolled back', domain: 'rollback.example.test' })).response.status, 409);
  const reopened = await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId);
  const linked = reopened.data.deals.find((item: any) => item.id === first.data.dealId);
  assert.equal(linked.companyId, first.data.companyId);
  assert.equal(linked.personId, first.data.personId);
  assert.equal(reopened.data.companies.some((item: any) => item.name === 'Rolled back'), false);
  const queue = reopened.data.tasks.filter((item: any) => item.targetId === linked.id);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].assigneeId, users[1]);
  assert.equal(queue[0].dueDate, intake.dueDate);
  const inbox = () => call(productivityGet, 'GET', undefined, viewer.cookie, owner.workspaceId);
  assert.ok((await inbox()).data.notifications.some((item: any) => item.taskId === first.data.taskId));
  const existing = { ...intakeDetails, companyId: linked.companyId, personId: linked.personId };
  const takeover = await submit({ ...existing, requestId: randomUUID(), name: 'Takeover lead' });
  const completed = await submit({ ...existing, requestId: randomUUID(), name: 'Completed lead' });
  assert.equal(takeover.response.status, 201);
  assert.equal(completed.response.status, 201);
  const reused = await submit({ ...intakeDetails, requestId: randomUUID(), companyId: company.data.id, personId: memberWrite.data.id, name: 'Reused records intake' });
  assert.equal(reused.response.status, 201);
  const ordinaryTask = await call(crmPost, 'POST', {
    type: 'task', targetType: 'deal', targetId: deal.data.id, title: 'Ordinary overdue task', dueDate: intake.dueDate,
  }, owner.cookie, owner.workspaceId);
  assert.equal(ordinaryTask.response.status, 201);
  async function verifyTeamTransfer() {
    // Historical follow-ups and old links must follow the surviving deal across teams.
    const deskEmail = 'desk-' + suffix + '@example.test';
    const desk = await register(deskEmail, 'Desk workspace');
    const created = await call(authPost, 'POST', { action: 'createWorkspace', name: 'Transfer workspace' }, owner.cookie);
    assert.equal(created.response.status, 201);
    const workspace = created.data.workspace.id;
    workspaces.push(workspace);
    assert.equal((await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Member' }, owner.cookie, workspace)).response.status, 200);
    const company = await call(crmPost, 'POST', { type: 'company', name: 'Transfer company' }, owner.cookie, workspace);
    const contact = await call(crmPost, 'POST', { type: 'person', name: 'Contact', companyId: company.data.id }, owner.cookie, workspace);
    const team = (name: string, id: string) =>
      call(salesTeamsPost, 'POST', { action: 'save', name, memberIds: [id] }, owner.cookie, workspace);
    const memberTeam = await team('Field team', users[1]);
    assert.equal((await call(authPost, 'POST', { action: 'setMember', email: deskEmail, role: 'Member' }, owner.cookie, workspace)).response.status, 200);
    const deskTeam = await team('Fictional second team', users[2]);
    assert.equal(deskTeam.response.status, 201);
    const rule = await call(followupsPost, 'POST', {
      name: 'Fictional transfer', stage: 'Proposal', title: 'Contact after transfer', assigneeId: users[0],
      offsetDays: 2, timeZone: 'UTC', enabled: true,
    }, owner.cookie, workspace);
    assert.equal(rule.response.status, 200);
    const create = async (name: string) => {
      const result = await call(crmPost, 'POST', { type: 'deal', name, companyId: company.data.id, personId: contact.data.id,
        stage: 'Lead', owner: 'Test', valueCents: 2500 }, owner.cookie, workspace);
      assert.equal(result.response.status, 201);
      return result.data;
    };
    const source = await create('Fictional alias'), target = await create('Fictional survivor');
    assert.equal((await call(crmPatch, 'PATCH', { type: 'deal', id: source.id, version: source.version,
      stage: 'Proposal' }, owner.cookie, workspace)).response.status, 200);
    const merge = (params: object) => call(lifecyclePost, 'POST', {
      type: 'deal', sourceId: source.id, targetId: target.id, ...params,
    }, owner.cookie, workspace);
    const preview = await merge({ action: 'previewMerge' });
    assert.equal(preview.response.status, 200);
    const merged = await merge({ action: 'merge', snapshot: preview.data.snapshot,
      resolutions: Object.fromEntries(preview.data.conflicts.map(({ key }: { key: string }) => [key, 'target'])) });
    assert.equal(merged.response.status, 200);
    const move = async (teamId: string, version: number) => {
      const result = await call(salesTeamsPost, 'POST', { action: 'assign', dealId: target.id, teamId, version }, owner.cookie, workspace);
      assert.equal(result.response.status, 200);
      return result.data.version;
    };
    const checkAlias = async (cookie: string, allowed: boolean) => {
      const link = await call(lifecycleGet, 'GET', undefined, cookie, workspace, '?action=resolve&type=deal&id=' + source.id);
      assert.equal(link.response.status, allowed ? 200 : 404);
      if (allowed) assert.equal(link.data.id, target.id);
      const history = await call(followupsGet, 'GET', undefined, cookie, workspace);
      assert.equal(history.response.status, 200);
      assert.equal(history.data.history.some((item: any) => item.snapshot.name === 'Fictional transfer'), allowed);
    };
    const version = await move(memberTeam.data.id, merged.data.version);
    await checkAlias(viewer.cookie, true);
    await checkAlias(desk.cookie, false);
    const list = await call(listsPost, 'POST', { action: 'create', name: 'Shared sales', objectType: 'deal', visibility: 'shared' }, owner.cookie, workspace);
    const listId = list.data.list.id;
    const add = await call(listsPost, 'POST', { action: 'addEntry', listId, recordId: target.id }, viewer.cookie, workspace);
    assert.equal(add.response.status, 201);
    const entry = { listId, entryId: add.data.entry.id, stage: 'Done', note: 'Moved to desk' };
    const editEntry = (cookie: string) => call(listsPatch, 'PATCH', entry, cookie, workspace);
    assert.equal((await editEntry(viewer.cookie)).response.status, 200);
    const assignedVersion = await move(deskTeam.data.id, version);
    await checkAlias(viewer.cookie, false);
    await checkAlias(desk.cookie, true);
    await checkAlias(owner.cookie, true);
    for (const cookie of [viewer.cookie, owner.cookie]) {
      assert.equal((await editEntry(cookie)).response.status, 404);
      assert.equal((await call(listsDelete, 'DELETE', entry, cookie, workspace)).response.status, 404);
    }
    assert.equal((await editEntry(desk.cookie)).response.status, 200);
    const listView = await call(listsGet, 'GET', undefined, owner.cookie, workspace, '?listId=' + listId);
    assert.equal(listView.data.entries[0].recordId, target.id);
    const linkedTask = await call(crmPost, 'POST', {
      type: 'task', targetType: 'deal', targetId: target.id, title: 'Desk follow-up',
    }, desk.cookie, workspace);
    const manager = await call(crmGet, 'GET', undefined, owner.cookie, workspace);
    assert.ok(manager.data.tasks.some((t: { id: number }) => t.id === linkedTask.data.id));
    const editTask = (t: typeof linkedTask.data) =>
      call(crmPatch, 'PATCH', { type: 'task', id: t.id, version: t.version, title: 'Updated task' }, owner.cookie, workspace);
    assert.equal((await editTask(linkedTask.data)).response.status, 404);
    const shared = await create('Fictional shared');
    const sharedTask = await call(crmPost, 'POST', {
      type: 'task', targetType: 'deal', targetId: shared.id, title: 'Shared follow-up',
    }, owner.cookie, workspace);
    assert.equal((await editTask(sharedTask.data)).response.status, 200);
    assert.equal((await call(crmDelete, 'DELETE', { type: 'task', id: sharedTask.data.id, version: 2 }, owner.cookie, workspace)).response.status, 200);
    const archivedTarget = { type: 'deal', id: target.id, version: assignedVersion };
    assert.equal((await call(lifecycleDelete, 'DELETE', archivedTarget, desk.cookie, workspace)).response.status, 200);
    const archivedDeal = async (cookie: string) => {
      const trash = await call(lifecycleGet, 'GET', undefined, cookie, workspace, '?action=trash');
      return trash.data.records.find((row: { id: number; type: string }) => row.type === 'deal' && row.id === target.id);
    };
    assert.equal((await archivedDeal(owner.cookie)).canRestore, false);
    assert.equal((await archivedDeal(desk.cookie)).canRestore, true);
    const restore = { ...archivedTarget, action: 'restore', version: assignedVersion + 1 };
    assert.equal((await call(lifecyclePost, 'POST', restore, owner.cookie, workspace)).response.status, 404);
    assert.equal((await call(lifecyclePost, 'POST', restore, desk.cookie, workspace)).response.status, 200);
    console.log('Team transfer passed for merged history, list entries, tasks and Trash.');
  }
  await verifyTeamTransfer();
  assert.equal((await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Viewer' }, owner.cookie, owner.workspaceId)).response.status, 200);
  const viewerRead = (handler: (request: Request) => Promise<Response>, query = '') =>
    call(handler, 'GET', undefined, viewer.cookie, owner.workspaceId, query);
  const viewerRecords = await viewerRead(crmGet);
  assert.equal(viewerRecords.response.status, 200);
  assert.deepEqual(viewerRecords.data.companies.map((item: any) => item.id), [company.data.id]);
  assert.deepEqual(viewerRecords.data.people.map((item: any) => item.id), [memberWrite.data.id]);
  assert.deepEqual(viewerRecords.data.deals.map((item: any) => item.id), [deal.data.id]);
  assert.deepEqual(viewerRecords.data.tasks.map((item: any) => item.id), [ordinaryTask.data.id]);
  assert.ok(!(await inbox()).data.notifications.some((item: any) => item.taskId === first.data.taskId));
  const pipeline = await viewerRead(reportsGet, '?metric=open&currency=USD');
  assert.equal(pipeline.response.status, 200);
  assert.deepEqual(pipeline.data.deals.map((item: any) => item.id), [deal.data.id]);
  const report = await viewerRead(reportsGet);
  assert.equal(report.response.status, 200);
  assert.equal(report.data.currencies[0].open.count, 1);
  assert.equal(report.data.overdue.count, 1);
  assert.deepEqual(report.data.overdue.taskIds, [ordinaryTask.data.id]);
  for (const [type, allowed, restricted] of [
    ['companies', 'Isolated company', intake.companyName],
    ['people', 'Member contact', intake.personName],
  ]) {
    const exported = await csvGet(new Request(`${origin}/api/csv?type=${type}`, {
      headers: { cookie: viewer.cookie, 'x-workspace-id': owner.workspaceId },
    }));
    assert.equal(exported.status, 200);
    const csv = await exported.text();
    assert.ok(csv.includes(allowed));
    assert.ok(!csv.includes(restricted));
  }
  assert.equal((await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Member' }, owner.cookie, owner.workspaceId)).response.status, 200);
  const complete = (id: number, version: number, done: boolean) => call(crmPatch, 'PATCH', { type: 'task', id, version, done }, viewer.cookie, owner.workspaceId);
  const done = await complete(completed.data.taskId, 1, true);
  assert.equal(done.response.status, 200);
  const manual = await call(crmPost, 'POST', { type: 'task', targetType: 'deal', targetId: linked.id, title: 'Lead intake follow-up' }, owner.cookie, owner.workspaceId);
  assert.equal(manual.response.status, 201);
  for (const [id, outcome] of [[linked.id, 'Booked'], [takeover.data.dealId, 'Taken over'], [completed.data.dealId, 'Booked']] as const) {
    const patch = { type: 'intake', id, outcome, reason: 'Fictional handoff confirmed' };
    const handoff = await call(crmPatch, 'PATCH', patch, viewer.cookie, owner.workspaceId);
    assert.equal(handoff.response.status, 200);
    assert.equal(handoff.data.outcome, outcome);
    assert.equal(handoff.data.resolvedBy, users[1]);
    assert.equal(Boolean(handoff.data.cancelledAt), id !== completed.data.dealId);
    assert.deepEqual((await read(id)).data, handoff.data);
    assert.deepEqual((await call(crmPatch, 'PATCH', patch, viewer.cookie, owner.workspaceId)).data, handoff.data);
  }
  assert.equal((await submit()).data.outcome, 'Booked');
  assert.equal((await complete(completed.data.taskId, done.data.version, false)).response.status, 409);
  const after = (await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).data.tasks;
  assert.deepEqual(after.find((item: any) => item.id === manual.data.id), manual.data);
  assert.deepEqual(after.find((item: any) => item.id === completed.data.taskId), done.data);
  assert.ok(!after.some((item: any) => [first.data.taskId, takeover.data.taskId].includes(item.id)));
  assert.ok(!(await inbox()).data.notifications.some((item: any) => item.taskId === first.data.taskId));
  const roster = (name: string, memberIds: string[]) => ({ action: 'save', name, memberIds, version: null });
  const north = roster('Fictional North', [users[0], users[1]]);
  const south = roster('Fictional South', [users[1]]);
  const saveRoster = (body: object, cookie = owner.cookie, workspaceId = owner.workspaceId) =>
    call(rosterPost, 'POST', body, cookie, workspaceId);
  assert.equal((await saveRoster(north, viewer.cookie)).response.status, 403);
  assert.equal((await saveRoster(north, viewer.cookie, viewer.workspaceId)).response.status, 409);
  assert.equal((await saveRoster(north)).response.status, 200);
  assert.equal((await saveRoster(south)).response.status, 200);
  assert.equal((await saveRoster({ ...north, name: 'fictional north' })).response.status, 409);
  const listed = await call(rosterGet, 'GET', undefined, owner.cookie, owner.workspaceId);
  assert.deepEqual(listed.data.territories.map((item: { name: string }) => item.name), [north.name, south.name]);
  assert.deepEqual((await call(rosterGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).data.territories,
    [{ name: north.name }, { name: south.name }]);
  assert.deepEqual((await call(rosterGet, 'GET', undefined, viewer.cookie, viewer.workspaceId)).data.territories, []);

  const enquiry = (territory: string, label: string, assigneeId = '') => ({
    ...existing, requestId: randomUUID(), name: 'Fictional routed intake ' + label, territory, assigneeId,
  });
  const routed = async (body: ReturnType<typeof enquiry>, expected = 201) => {
    const result = await submit(body);
    assert.equal(result.response.status, expected);
    return result.data;
  };
  const firstEnquiry = enquiry(north.name, '1', users[1]);
  const firstRouted = await routed(firstEnquiry);
  assert.deepEqual(await routed(firstEnquiry, 200), firstRouted);
  await routed({ ...firstEnquiry, territory: south.name }, 409);
  const otherRouted = await routed(enquiry(south.name, 'South'));
  await routed({ ...enquiry(north.name, 'Rejected'), personId: 2147483647 }, 404);
  const secondRouted = await routed(enquiry('fictional north', '2'));
  const thirdRouted = await routed(enquiry(north.name, '3'));
  assert.deepEqual([firstRouted.assigneeId, secondRouted.assigneeId, thirdRouted.assigneeId, otherRouted.assigneeId],
    [users[0], users[1], users[0], users[1]]);
  const parallel = await Promise.all([routed(enquiry(north.name, '4')), routed(enquiry(north.name, '5'))]);
  assert.deepEqual(parallel.map(row => row.assigneeId).sort(), [...north.memberIds].sort());
  const savedRouting = (await call(crmGet, 'GET', undefined, owner.cookie, owner.workspaceId)).data;
  for (const result of [firstRouted, secondRouted, thirdRouted, otherRouted, ...parallel]) {
    assert.deepEqual((await read(result.dealId)).data, result);
    assert.equal(result.assignedOwnerId, result.assigneeId);
    const expectedEmail = emails[users.indexOf(result.assigneeId)];
    const persisted = savedRouting.deals.find((row: { id: number }) => row.id === result.dealId);
    assert.equal(persisted.owner, expectedEmail);
    assert.equal(savedRouting.deals.filter((row: { name: string }) => row.name === persisted.name).length, 1);
    assert.deepEqual(savedRouting.tasks.filter((row: { targetType: string; targetId: number }) => row.targetType === 'deal' && row.targetId === result.dealId)
      .map((row: { id: number; assigneeId: string }) => [row.id, row.assigneeId]), [[result.taskId, result.assigneeId]]);
  }
  assert.equal(secondRouted.routingReason, 'Territory rotation: Fictional North.');
  assert.equal((await routed(enquiry('Fictional unlisted', 'No roster', users[0]))).routingReason,
    'Manual fallback: no roster for Fictional unlisted.');
  const setSecondRole = (role: 'Viewer' | 'Member') =>
    call(authPost, 'POST', { action: 'setMember', email: emails[1], role }, owner.cookie, owner.workspaceId);
  assert.equal((await setSecondRole('Viewer')).response.status, 200);
  assert.equal((await call(rosterGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await saveRoster(north, viewer.cookie)).response.status, 403);
  assert.equal((await call(crmPost, 'POST', { ...enquiry(north.name, 'Viewer'), preparedBy: users[1] },
    viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId, `?intake=${firstRouted.dealId}`)).response.status, 403);
  const nextNorth = await routed(enquiry(north.name, 'Skip ineligible'));
  assert.equal(nextNorth.assigneeId, users[0]);
  await routed(enquiry(south.name, 'No fallback'), 409);
  const fallback = await routed(enquiry(south.name, 'No eligible', users[0]));
  assert.equal(fallback.assigneeId, users[0]);
  assert.equal(fallback.routingReason, 'Manual fallback: no eligible members in Fictional South.');
  assert.equal((await setSecondRole('Member')).response.status, 200);
  const savedSouth = listed.data.territories.find((item: { name: string }) => item.name === south.name);
  assert.equal((await saveRoster({ ...savedSouth, action: 'save', memberIds: [users[0]] })).response.status, 200);
  assert.equal((await saveRoster({ ...savedSouth, action: 'remove' })).response.status, 409);
  assert.deepEqual(await routed(firstEnquiry, 200), firstRouted);
  console.log('Territory intake passed: ordered and independent rotation, atomic failed writes, retries, concurrent owners, persisted reasons, fallback and role isolation.');

  const archive = (id: number, version: number) => call(crmDelete, 'DELETE', { type: 'task', id, version }, viewer.cookie, owner.workspaceId);
  assert.equal((await archive(reused.data.taskId, 1)).response.status, 409);
  const archivePayload = { workspaceId: owner.workspaceId, dealId: deal.data.id };
  await client.query(`INSERT INTO tasks (workspace_id,target_type,target_id,title,done)
    SELECT $1,'deal',$2,'Fictional capacity task ' || number,true FROM generate_series(1,500-(
      SELECT count(*)::integer FROM tasks WHERE workspace_id=$1 AND cancelled_at IS NULL AND archived_at IS NULL)) AS number`,
    [archivePayload.workspaceId, archivePayload.dealId]);
  const replacement = { type: 'task', targetType: 'deal', targetId: deal.data.id, title: 'New task after archiving completed intake' };
  assert.equal((await call(crmPost, 'POST', replacement, owner.cookie, owner.workspaceId)).response.status, 409);
  assert.equal((await archive(completed.data.taskId, done.data.version - 1)).response.status, 409);
  assert.equal((await archive(completed.data.taskId, done.data.version)).response.status, 200);
  const archived = (await read(completed.data.dealId)).data;
  assert.equal(archived.taskId, completed.data.taskId);
  assert.equal(archived.outcome, 'Booked');
  assert.equal(archived.reason, 'Fictional handoff confirmed');
  assert.ok(archived.archivedAt);
  assert.equal(archived.cancelledAt, null);
  assert.equal((await call(crmPost, 'POST', replacement, owner.cookie, owner.workspaceId)).response.status, 201);
  assert.equal((await archive(completed.data.taskId, done.data.version)).response.status, 200);
  assert.ok(!(await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId)).data.tasks
    .some((item: any) => item.id === completed.data.taskId));
  const reassign = { type: 'task', id: completed.data.taskId, version: done.data.version, assigneeId: users[0] };
  assert.equal((await call(crmPatch, 'PATCH', reassign, viewer.cookie, viewer.workspaceId)).response.status, 404);
  assert.equal((await call(crmGet, 'GET', undefined, viewer.cookie, viewer.workspaceId, `?intake=${linked.id}`)).response.status, 404);
  assert.equal((await call(crmPost, 'POST', { ...existing, preparedBy: users[1] }, viewer.cookie, viewer.workspaceId)).response.status, 404);
  assert.equal((await call(authPost, 'POST', { action: 'setMember', email: emails[1], role: 'Viewer' }, owner.cookie, owner.workspaceId)).response.status, 200);
  assert.equal((await call(crmPost, 'POST', intake, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmPatch, 'PATCH', reassign, viewer.cookie, owner.workspaceId)).response.status, 403);
  assert.equal((await call(crmGet, 'GET', undefined, viewer.cookie, owner.workspaceId, `?intake=${linked.id}`)).response.status, 403);
  assert.equal((await submit({ ...existing, requestId: randomUUID() })).response.status, 409);
  console.log('Anonymous denial, sign-in, workspace isolation, Admin/Member/Viewer roles, and link isolation passed.');
} finally {
  if (workspaces.length) {
    await client.query('DELETE FROM crm_lists WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_record_lifecycle_events WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_followup_executions WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_followup_rules WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM record_changes WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM tasks WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM notes WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM deals WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM people WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM companies WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_memberships WHERE workspace_id = ANY($1::uuid[])', [workspaces]);
    await client.query('DELETE FROM crm_workspaces WHERE id = ANY($1::uuid[])', [workspaces]);
  }
  if (users.length) { await client.query('DELETE FROM crm_sessions WHERE user_id = ANY($1::uuid[])', [users]); await client.query('DELETE FROM crm_users WHERE id = ANY($1::uuid[])', [users]); }
  await client.end();
}

}
void main().catch(error => { console.error(error); process.exitCode = 1; });
