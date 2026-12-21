import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { GET as authGet, POST as authPost } from './support/auth-fixture';
import { GET as crmGet, POST as crmPost, PATCH as crmPatch } from '../app/api/crm/route';
import { GET as ruleGet, POST as rulePost } from '../app/api/followups/route';
import { GET as inboxGet } from '../app/api/productivity/route';
import { GET as fieldsGet, PATCH as fieldsPatch, POST as fieldsPost, PUT as fieldsPut } from '../app/api/custom-fields/route';
import { POST as lifecyclePost } from '../app/api/records/lifecycle/route';
import { dueDate } from '../server/followups';
const db = new Client({ connectionString: process.env.DATABASE_URL });
if (!process.env.DATABASE_URL) throw Error('Explicit disposable DATABASE_URL required');
type Account = { cookie: string; workspace: string; user: string; email: string };
type Handler = (r: Request) => Promise<Response>;
const origin = process.env.FOLIO_APP_URL || 'http://localhost';
async function call(handler: Handler, actor?: Account, body?: object, method = body ? 'POST' : 'GET', workspace?: string, path = '/api/test') {
 const r = await handler(new Request(origin+path, { method, headers: { ...(body ? { origin, 'content-type': 'application/json' } : {}), ...(actor ? { cookie: actor.cookie, 'x-workspace-id': workspace || actor.workspace } : {}) }, body: body ? JSON.stringify(body) : undefined }));return { status: r.status, data: await r.json() };
}
async function main() {
 await db.connect(); const accounts: Account[] = []; const tag = randomUUID();const trigger='followup_fault_'+Date.now();
 try {
  const register = async (label: string) => { const email=`${label}-${tag}@example.test`;const r=await call(authPost,undefined,{action:'register',email,password:'Fictional safe password 123!',workspaceName:`CFV3 ${label}`});assert.equal(r.status,201);
   const login=await authPost(new Request(origin+'/api/auth',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({action:'login',email,password:'Fictional safe password 123!'})}));assert.equal(login.status,200);
   const token=login.headers.get('set-cookie')!.split(';')[0];const me=await call(authGet,{cookie:token,workspace:'',user:'',email});const a={cookie:token,workspace:me.data.workspaces[0].id,user:me.data.user.id,email};accounts.push(a);return a; };
  const admin=await register('admin'),member=await register('member'),viewer=await register('viewer'),outsider=await register('outsider');
  for(const [a,role] of [[member,'Member'],[viewer,'Viewer']] as const)assert.equal((await call(authPost,admin,{action:'setMember',email:a.email,role})).status,200);
  const inWorkspace=(a:Account)=>({...a,workspace:admin.workspace});const m=inWorkspace(member),v=inWorkspace(viewer);
  assert.equal((await call(ruleGet)).status,401);assert.equal((await call(ruleGet,outsider,undefined,'GET',admin.workspace)).status,404);
  const company=(await call(crmPost,admin,{type:'company',name:'CFV3 Follow-up Company'})).data;
  const person=(await call(crmPost,admin,{type:'person',name:'CFV3 Rep',email:'rep.'+tag+'@example.test',companyId:company.id})).data;
  let deal=(await call(crmPost,admin,{type:'deal',name:'CFV3 Proposal',companyId:company.id,personId:person.id,stage:'Lead',owner:'Untrusted free text owner',valueCents:10000,currency:'USD'})).data;
  const input={name:'Proposal next step',stage:'Proposal',title:'Review fictional proposal',assigneeId:member.user,offsetDays:2,timeZone:'Asia/Kolkata',enabled:true};
  assert.equal((await call(rulePost,m,input)).status,403);assert.equal((await call(rulePost,v,input)).status,403);
  assert.equal((await call(rulePost,admin,{...input,timeZone:'Invalid/Zone'})).status,400);
  assert.equal((await call(rulePost,admin,{...input,assigneeId:outsider.user})).status,409);
  let created=await call(rulePost,admin,input);assert.equal(created.status,200);let rule=created.data.rule;
  const earlierProposal = await call(crmPost, admin, { type: 'deal', name: 'Existing proposal', companyId: company.id,
    personId: person.id, stage: 'Proposal', owner: deal.owner, valueCents: deal.valueCents });
  assert.equal(earlierProposal.status, 201);
  const qualification = await call(fieldsPost, admin, { objectType: 'deal', kind: 'checkbox', name: 'Qualified', required: false, unique: false });
  assert.equal(qualification.status, 201);
  const fieldId = qualification.data.id;
  const config = { action: 'stageRequirements', stage: 'Proposal', fieldKeys: ['valueCents', fieldId] };
  for (const actor of [m, v]) assert.equal((await call(fieldsPatch, actor, config, 'PATCH')).status, 403);
  assert.equal((await call(fieldsPatch, outsider, config, 'PATCH')).status, 400);
  assert.equal((await call(fieldsPatch, admin, config, 'PATCH')).status, 200);
  assert.deepEqual((await call(fieldsGet, m)).data.stageRequirements.Proposal, config.fieldKeys);
  assert.deepEqual((await call(fieldsGet, outsider)).data.stageRequirements, {});

  const proposal = { type: 'deal', name: 'Fictional direct proposal', companyId: company.id,
    personId: person.id, stage: 'Proposal', owner: deal.owner, valueCents: 0 };
  const workspaceEventCount = async () => (await db.query(
    'select count(*)::int as count from deal_stage_events where workspace_id=$1', [admin.workspace],
  )).rows[0].count;
  const beforeCreate = await workspaceEventCount();
  const invalidCreate = await call(crmPost, m, proposal);
  assert.equal(invalidCreate.status, 422);
  assert.deepEqual(invalidCreate.data.missingStageFields, ['Qualified']);
  const rejectedRows = await db.query('select id from deals where workspace_id=$1 and name=$2', [admin.workspace, proposal.name]);
  assert.deepEqual(rejectedRows.rows, [], 'Rejected creation rolls back the deal');
  assert.equal(await workspaceEventCount(), beforeCreate, 'Rejected creation writes no stage event');

  const validCreate = await call(crmPost, m, { ...proposal, customValues: { [fieldId]: false } });
  assert.equal(validCreate.status, 201);
  const createdDeal = (await call(crmGet, m)).data.deals.find((row: { id: number }) => row.id === validCreate.data.id);
  assert.equal(createdDeal?.stage, 'Proposal');
  const createdValues = (await call(fieldsGet, m)).data.values;
  assert.equal(createdValues.find((row: { fieldId: string; recordId: number }) =>
    row.fieldId === fieldId && row.recordId === validCreate.data.id)?.value, false);
  const createdEvents = await db.query('select from_stage, to_stage from deal_stage_events where deal_id=$1', [validCreate.data.id]);
  assert.deepEqual(createdEvents.rows, [{ from_stage: null, to_stage: 'Proposal' }]);
  assert.equal((await call(crmPost, m, { ...proposal, name: 'Fictional ungated lead', stage: 'Lead' })).status, 201);

  const eventCount = async () => (await db.query('select count(*) from deal_stage_events where deal_id=$1', [deal.id])).rows[0].count;
  const initialEvents = Number(await eventCount());
  const merge = { type: 'deal', sourceId: earlierProposal.data.id, targetId: deal.id };
  const preview = await call(lifecyclePost, admin, { ...merge, action: 'previewMerge' });
  assert.equal(preview.status, 200);
  const rejectedMerge = await call(lifecyclePost, admin, { ...merge, action: 'merge', snapshot: preview.data.snapshot,
    resolutions: { name: 'target', stage: 'source' } });
  assert.equal(rejectedMerge.status, 422);
  const seed = await call(fieldsPut, m, { objectType: 'deal', recordId: deal.id, version: deal.version, values: { [fieldId]: false } }, 'PUT');
  assert.equal(seed.status, 200);
  deal = { ...deal, version: seed.data.version };
  const transition = { type: 'deal', id: deal.id, version: deal.version, stage: 'Proposal' };
  const qualificationValue = async (recordId = deal.id) => (await call(fieldsGet, m)).data.values.find(
    (row: { fieldId: string; recordId: number }) => row.fieldId === fieldId && row.recordId === recordId)?.value;
  assert.equal(await qualificationValue(), false);
  const rejected = await call(crmPatch, m, { ...transition, valueCents: 0, customValues: { [fieldId]: null } }, 'PATCH');
  assert.equal(rejected.status, 422);
  assert.deepEqual(rejected.data.missingStageFields, ['Qualified']);
  const unchanged = (await call(crmGet, m)).data;
  assert.deepEqual(unchanged.deals.find((row: { id: number }) => row.id === deal.id), deal);
  assert.ok(unchanged.deals.some((row: { id: number }) => row.id === earlierProposal.data.id));
  assert.equal(unchanged.tasks.length, 0);
  assert.equal(Number(await eventCount()), initialEvents);
  assert.equal(await qualificationValue(), false, 'A rejected move rolls back the submitted field clear');
  const correction = { ...transition, valueCents: 0, customValues: { [fieldId]: false } };
  assert.equal((await call(crmPatch, v, correction, 'PATCH')).status, 403);
  assert.equal((await call(crmPatch, outsider, correction, 'PATCH')).status, 404);
  const moved = await call(crmPatch, m, correction, 'PATCH');
  assert.equal(moved.status, 200);
  deal = moved.data;
  assert.equal(deal.valueCents, 0);
  assert.equal(Number(await eventCount()), initialEvents + 1);
  assert.equal(await qualificationValue(), false);
  let snapshot=(await call(crmGet,admin)).data;let generated=snapshot.tasks.filter((t:any)=>t.targetId===deal.id);assert.equal(generated.length,1);assert.equal(generated[0].assigneeId,member.user);assert.equal(generated[0].dueDate,dueDate(new Date(),'Asia/Kolkata',2));
  // Actor/self assignment suppresses a notice; changing as Admin for a second entry creates one recipient notice.
  assert.equal((await call(inboxGet,m)).data.notifications.filter((n:any)=>n.taskId===generated[0].id).length,0);
  assert.equal((await call(crmPatch,m,{type:'deal',id:deal.id,version:1,stage:'Proposal'},'PATCH')).status,409);
  assert.equal((await call(crmPatch,m,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).status,200);
  assert.equal((await call(ruleGet,admin)).data.history.length,1);
  assert.equal(Number(await eventCount()), initialEvents + 1);

  const survivor = await call(crmPost, admin, { type: 'deal', name: 'Qualified merge survivor', companyId: company.id,
    personId: person.id, stage: 'Lead', owner: earlierProposal.data.owner, valueCents: earlierProposal.data.valueCents });
  assert.equal(survivor.status, 201);
  const sourceSeed = await call(fieldsPut, m, { objectType: 'deal', recordId: earlierProposal.data.id,
    version: earlierProposal.data.version, values: { [fieldId]: false } }, 'PUT');
  assert.equal(sourceSeed.status, 200);
  assert.equal(await qualificationValue(earlierProposal.data.id), false);
  assert.equal(await qualificationValue(survivor.data.id), undefined);
  const qualifiedMerge = { ...merge, targetId: survivor.data.id };
  const qualifiedPreview = await call(lifecyclePost, admin, { ...qualifiedMerge, action: 'previewMerge' });
  assert.equal(qualifiedPreview.status, 200);
  const merged = await call(lifecyclePost, admin, { ...qualifiedMerge, action: 'merge', snapshot: qualifiedPreview.data.snapshot,
    resolutions: { name: 'target', stage: 'source' } });
  assert.equal(merged.status, 200);
  assert.equal(merged.data.targetId, survivor.data.id);
  const activeDeals = (await call(crmGet, m)).data.deals;
  assert.equal(activeDeals.find((row: { id: number }) => row.id === survivor.data.id)?.stage, 'Proposal');
  assert.equal(await qualificationValue(survivor.data.id), false, 'The survivor retains the qualification copied from the source');

  assert.equal((await call(fieldsPatch, admin, { action: 'archive', id: fieldId }, 'PATCH')).status, 200);
  assert.deepEqual((await call(fieldsGet, m)).data.stageRequirements.Proposal, ['valueCents']);
  console.log('Stage requirements passed: Admin configuration, rejected Member move with no side effects, zero/false correction, stale/replayed moves, Viewer and workspace isolation.');
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Discovery'},'PATCH')).data;
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).data;
  generated=(await call(crmGet,admin)).data.tasks.filter((t:any)=>t.targetId===deal.id);assert.equal(generated.length,2);
  assert.equal((await call(inboxGet,m)).data.notifications.filter((n:any)=>generated.some((t:any)=>t.id===n.taskId)).length,1);
  assert.equal((await call(inboxGet,v)).data.notifications.length,0);
  // A downgraded fixed assignee blocks the entire transition, with history/version intact.
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Discovery'},'PATCH')).data;
  await call(authPost,admin,{action:'setMember',email:member.email,role:'Viewer'});
  const beforeEvents=Number((await db.query('select count(*) from deal_stage_events where deal_id=$1',[deal.id])).rows[0].count);
  assert.equal((await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).status,409);
  assert.equal((await call(crmGet,admin)).data.deals.find((d:any)=>d.id===deal.id).stage,'Discovery');
  assert.equal(Number((await db.query('select count(*) from deal_stage_events where deal_id=$1',[deal.id])).rows[0].count),beforeEvents);
  await call(authPost,admin,{action:'setMember',email:member.email,role:'Member'});
  created=await call(rulePost,admin,{...rule,title:'Force fault '+tag});assert.equal(created.status,200);rule=created.data.rule;
  assert.equal((await call(rulePost,admin,{...rule,version:1})).status,409);
  // Actual PostgreSQL task failure proves rollback, rather than merely mocking an expected error.
  await db.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title LIKE 'Force fault %' THEN RAISE EXCEPTION 'fictional task insert failure'; END IF; RETURN NEW; END $$`);
  await db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
  assert.equal((await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).status,503);
  assert.equal((await call(ruleGet,admin)).data.history.length,2);assert.equal((await call(crmGet,admin)).data.deals.find((d:any)=>d.id===deal.id).version,deal.version);
  await db.query(`DROP TRIGGER ${trigger} ON tasks`);await db.query(`DROP FUNCTION ${trigger}()`);
  rule=(await call(rulePost,admin,{...rule,title:'Recovered follow-up'})).data.rule;
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).data;
  assert.equal((await call(ruleGet,admin)).data.history.length,3);
  const disabled = await call(rulePost, admin, { ...rule, enabled: false });
  assert.equal(disabled.status, 200);
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Discovery'},'PATCH')).data;
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).data;
  const ordinaryHistory = (await call(ruleGet, admin)).data.history;
  assert.deepEqual(ordinaryHistory.map((execution: { dealId: number }) => execution.dealId), [deal.id, deal.id, deal.id]);

  assert.equal((await call(rulePost, admin, { ...disabled.data.rule, enabled: true })).status, 200);
  const intake = await call(crmPost, admin, {
    type: 'intake', preparedBy: admin.user, requestId: randomUUID(), name: 'Fictional clinic intake', companyId: company.id,
    personId: person.id, assigneeId: member.user, dueDate: '2027-03-05',
  });
  assert.equal(intake.status, 201);
  const intakeDealId = intake.data.dealId;
  const intakeMove = await call(crmPatch, admin, {
    type: 'deal', id: intakeDealId, version: 1, stage: 'Proposal',
  }, 'PATCH');
  assert.equal(intakeMove.status, 200);
  const writerHistory = await call(ruleGet, m);
  assert.equal(writerHistory.status, 200);
  assert.equal(writerHistory.data.history.length, ordinaryHistory.length + 1);
  assert.equal(writerHistory.data.history[0].dealId, intakeDealId);
  const viewerHistory = await call(ruleGet, v);
  assert.equal(viewerHistory.status, 200);
  assert.deepEqual(viewerHistory.data.history, ordinaryHistory);

  assert.equal(dueDate(new Date('2026-03-08T04:30:00Z'),'America/New_York',1),'2026-03-08');assert.equal(dueDate(new Date('2026-03-08T04:30:00Z'),'Asia/Kolkata',1),'2026-03-09');
  const path = '/api/crm?view=stage-batch';
  const batch = (actor: Account, body: object) => call(crmPatch, actor, body, 'PATCH', undefined, path);
  const latest = (actor: Account) => call(crmGet, actor, undefined, 'GET', undefined, path);
  const newDeal = async (actor: Account, name: string, companyId: number, personId: number) => {
    const result = await call(crmPost, actor, { type: 'deal', name, companyId, personId, owner: 'Fictional owner', stage: 'Lead', valueCents: 0 });
    assert.equal(result.status, 201);
    return { id: result.data.id as number, version: result.data.version as number };
  };
  const readDeal = async (id: number) => {
    const record = (await db.query('select stage, version, lost_reason from deals where id=$1', [id])).rows[0];
    const { rows: events } = await db.query('select * from deal_stage_events where deal_id=$1 order by id', [id]);
    const { rows: tasks } = await db.query("select * from tasks where target_type='deal' and target_id=$1 order by id", [id]);
    const { rows: changes } = await db.query("select * from record_changes where record_type='deal' and record_id=$1 order by id", [id]);
    return { record, events, tasks, changes };
  };
  const first = await newDeal(admin, 'Fictional same name', company.id, person.id);
  const excluded = await newDeal(admin, 'Fictional same name', company.id, person.id);
  const localInvalid = await newDeal(admin, 'Fictional invalid', company.id, person.id);
  const stale = await newDeal(admin, 'Fictional stale', company.id, person.id);
  const failed = await newDeal(admin, 'Fictional fault', company.id, person.id);
  const peer = await newDeal(admin, 'Fictional peer', company.id, person.id);
  const otherCompany = (await call(crmPost, outsider, { type: 'company', name: 'Other fictional company' })).data;
  const otherPerson = (await call(crmPost, outsider, { type: 'person', name: 'Other fictional contact', companyId: otherCompany.id })).data;
  const foreign = await newDeal(outsider, 'Other fictional deal', otherCompany.id, otherPerson.id);
  const batchRule = await call(rulePost, admin, { ...input, name: 'Lost follow-up', stage: 'Lost', title: 'Batch follow-up ' + tag });
  assert.equal(batchRule.status, 200);
  const records = [first, excluded].map(row => ({ ...row, lostReason: 'Fictional project cancelled' }));
  const previewInput = { mode: 'preview', stage: 'Lost', records };
  assert.equal((await batch(v, previewInput)).status, 403);
  assert.equal((await latest(v)).status, 403);
  const { rows: [count] } = await db.query('select count(*)::int as total from tasks where workspace_id=$1 and cancelled_at is null and archived_at is null', [admin.workspace]);
  const { rows: filler } = await db.query(
    "insert into tasks (workspace_id, target_type, target_id, title) select $1, 'company', $2, 'Fictional capacity task' from generate_series(1, $3::int) returning id",
    [admin.workspace, company.id, 499 - count.total],
  );
  const firstBefore = await readDeal(first.id);
  const excludedBefore = await readDeal(excluded.id);
  const batchPreview = await batch(m, previewInput);
  assert.equal(batchPreview.status, 200);
  assert.deepEqual(batchPreview.data.results.map((row: { status: string }) => row.status), ['ready', 'blocked']);
  assert.match(batchPreview.data.results[1].message, /500-task limit/);
  assert.deepEqual(await readDeal(first.id), firstBefore);
  assert.deepEqual(await readDeal(excluded.id), excludedBefore);
  assert.equal((await latest(m)).data.receipt, null);

  await db.query('update tasks set cancelled_at=now() where id=$1', [filler[0].id]);
  await db.query(
    "insert into tasks (workspace_id, target_type, target_id, title, done, archived_at, archived_by) values ($1, 'company', $2, 'Fictional archived task', true, now(), $3)",
    [admin.workspace, company.id, admin.user],
  );
  const afterCapacityChanged = await batch(m, previewInput);
  assert.deepEqual(afterCapacityChanged.data.results.map((row: { status: string }) => row.status), ['ready', 'ready']);
  const confirmation = {
    ...previewInput, mode: 'confirm', batchId: randomUUID(),
    records: records.map((row, index) => ({ ...row, approved: batchPreview.data.results[index].status === 'ready' })),
  };
  assert.equal((await batch(v, confirmation)).status, 403);
  const [result, concurrentRetry] = await Promise.all([batch(m, confirmation), batch(m, confirmation)]);
  assert.equal(result.status, 200);
  assert.deepEqual(concurrentRetry, result);
  assert.deepEqual(result.data.results.map((row: { status: string }) => row.status), ['moved', 'skipped']);
  assert.deepEqual(await readDeal(excluded.id), excludedBefore, 'A deal excluded by preview retains its stage, version, history and tasks after capacity opens');
  const firstAfter = await readDeal(first.id);
  assert.equal(firstAfter.record.stage, 'Lost');
  assert.equal(firstAfter.record.version, first.version + 1);
  assert.equal(firstAfter.events.length, firstBefore.events.length + 1);
  assert.equal(firstAfter.tasks.length, firstBefore.tasks.length + 1);
  assert.equal(firstAfter.changes.length, firstBefore.changes.length + 1);
  assert.deepEqual((await latest(m)).data.receipt, result.data);
  assert.equal((await latest(admin)).data.receipt, null);
  assert.equal((await batch(m, { ...confirmation, stage: 'Won' })).status, 409);
  await db.query('delete from tasks where id=any($1::int[])', [filler.map(row => row.id)]);

  const bumped = await call(crmPatch, admin, { type: 'deal', ...stale, owner: 'Changed after selection' }, 'PATCH');
  assert.equal(bumped.status, 200);
  const unchangedBatchRows = [localInvalid, foreign, stale, failed];
  const before = await Promise.all(unchangedBatchRows.map(row => readDeal(row.id)));
  const peerBefore = await readDeal(peer.id);
  await db.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.target_type = 'deal' AND NEW.target_id = ${failed.id} THEN RAISE EXCEPTION 'fictional task insert failure'; END IF; RETURN NEW; END $$`);
  await db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
  const mixed = {
    mode: 'confirm', stage: 'Lost', batchId: randomUUID(),
    records: [
      { ...localInvalid, approved: true, lostReason: '  ' },
      ...[foreign, stale, failed, peer].map(row => ({ ...row, approved: true, lostReason: 'Fictional deal ended' })),
    ],
  };
  const combined = await batch(m, mixed);
  assert.equal(combined.status, 200);
  assert.deepEqual(combined.data.results.map((row: { status: string }) => row.status), ['blocked', 'blocked', 'blocked', 'blocked', 'moved']);
  assert.match(combined.data.results[0].message, /Lost reason/);
  assert.deepEqual(combined.data.results[1], { id: foreign.id, status: 'blocked', message: 'The record was not found.' });
  assert.match(combined.data.results[2].message, /changed since/);
  assert.match(combined.data.results[3].message, /could not be saved/);
  assert.deepEqual(await batch(m, mixed), combined);
  assert.deepEqual(await Promise.all(unchangedBatchRows.map(row => readDeal(row.id))), before);
  const peerAfter = await readDeal(peer.id);
  assert.equal(peerAfter.record.stage, 'Lost');
  assert.equal(peerAfter.events.length, peerBefore.events.length + 1);
  assert.equal(peerAfter.tasks.length, peerBefore.tasks.length + 1);
  assert.deepEqual((await latest(m)).data.receipt, combined.data);
  const batchField = await call(fieldsPost, admin, {
    objectType: 'deal', kind: 'checkbox', name: 'Batch qualification', required: false, unique: false,
  });
  assert.equal(batchField.status, 201);
  const requirements = { action: 'stageRequirements', stage: 'Discovery', fieldKeys: [batchField.data.id] };
  const gatedPreview = { mode: 'preview', stage: 'Discovery', records: [localInvalid] };
  const gateBaseline = await readDeal(localInvalid.id);
  assert.equal((await batch(m, gatedPreview)).data.results[0].status, 'ready');
  assert.equal((await call(fieldsPatch, admin, requirements, 'PATCH')).status, 200);
  const gatedConfirmation = await batch(m, {
    ...gatedPreview, mode: 'confirm', batchId: randomUUID(), records: [{ ...localInvalid, approved: true }],
  });
  assert.equal(gatedConfirmation.status, 200);
  for (const response of [gatedConfirmation, await batch(m, gatedPreview)]) {
    assert.equal(response.data.results[0].status, 'blocked');
    assert.equal(response.data.results[0].message, 'Required for Discovery: Batch qualification.');
  }
  assert.deepEqual(await readDeal(localInvalid.id), gateBaseline);
  // Seed through SQL so the selection fixture does not consume the CRM write budget.
  const { rows: limitDeals } = await db.query<{ id: number; version: number }>(
    `insert into deals (workspace_id, company_id, person_id, name, stage, owner, value_cents, currency)
     select $1, $2, $3, 'Fictional batch limit deal ' || n, 'Lead', 'Fictional owner', 0, 'USD'
     from generate_series(1, 21) as series(n) returning id, version`,
    [admin.workspace, company.id, person.id],
  );
  const limitRecords = limitDeals.map(row => ({ ...row, lostReason: 'Fictional project ended' }));
  const readLimitDeals = () => Promise.all(limitDeals.map(row => readDeal(row.id)));
  const limitBaseline = await readLimitDeals();
  assert.deepEqual((await latest(m)).data.receipt, gatedConfirmation.data);

  const limitPreview = { mode: 'preview', stage: 'Lost', records: limitRecords };
  const atLimit = await batch(m, { ...limitPreview, records: limitRecords.slice(0, 20) });
  assert.equal(atLimit.status, 200);
  assert.deepEqual(atLimit.data.results.map((row: { id: number; status: string }) => [row.id, row.status]),
    limitRecords.slice(0, 20).map(row => [row.id, 'ready']));
  const lastDealPreview = await batch(m, { ...limitPreview, records: limitRecords.slice(20) });
  assert.equal(lastDealPreview.status, 200);
  assert.equal(lastDealPreview.data.results[0].status, 'ready');
  assert.deepEqual(await batch(m, limitPreview), { status: 400, data: { error: 'Select 1–20 deals.' } });

  const oversizedConfirmation = await batch(m, {
    ...limitPreview, mode: 'confirm', batchId: randomUUID(),
    records: limitRecords.map(row => ({ ...row, approved: true })),
  });
  assert.deepEqual(oversizedConfirmation, { status: 400, data: { error: 'Select 1–20 deals.' } });
  assert.deepEqual(await readLimitDeals(), limitBaseline, 'Oversized selection leaves deals, history, and tasks unchanged');
  assert.deepEqual((await latest(m)).data.receipt, gatedConfirmation.data, 'Oversized selection preserves the latest receipt');
  console.log('Stage batches passed: read-only preview, selection limit, capacity exclusion, stale and invalid rows, workspace roles, per-deal rollback, concurrent retry and saved outcomes.');
  console.log('Follow-ups passed: persisted rule/task/history, roles/isolation, fixed identity, timezone/DST, no-op/replay/re-entry, notices, stale rule, downgraded assignee, actual task-failure atomic rollback/recovery, disable and intake history visibility.');
 } finally {
  await db.query(`DROP TRIGGER IF EXISTS ${trigger} ON tasks`);await db.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
  for(const a of accounts){
   await db.query('delete from crm_followup_executions where workspace_id=$1',[a.workspace]);await db.query('delete from crm_followup_rules where workspace_id=$1',[a.workspace]);
   for(const table of ['crm_notifications','crm_record_lifecycle_events','record_changes','deal_stage_events','notes','tasks','crm_workspace_seeds','crm_lists','crm_custom_values','crm_custom_fields'])await db.query(`delete from ${table} where workspace_id=$1`,[a.workspace]);
   await db.query('delete from deals where workspace_id=$1',[a.workspace]);await db.query('delete from people where workspace_id=$1',[a.workspace]);await db.query('delete from companies where workspace_id=$1',[a.workspace]);await db.query('delete from crm_memberships where workspace_id=$1',[a.workspace]);await db.query('delete from crm_workspaces where id=$1',[a.workspace]);
  }
  for(const a of accounts){await db.query('delete from crm_sessions where user_id=$1',[a.user]);await db.query('delete from crm_users where id=$1',[a.user]);}
  await db.end();
 }
}
main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
