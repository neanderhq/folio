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
async function call(handler: Handler, actor?: Account, body?: object, method = body ? 'POST' : 'GET', workspace?: string) {
 const r = await handler(new Request(origin+'/api/test', { method, headers: { ...(body ? { origin, 'content-type': 'application/json' } : {}), ...(actor ? { cookie: actor.cookie, 'x-workspace-id': workspace || actor.workspace } : {}) }, body: body ? JSON.stringify(body) : undefined }));return { status: r.status, data: await r.json() };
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
