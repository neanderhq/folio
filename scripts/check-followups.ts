import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { GET as authGet, POST as authPost } from './support/auth-fixture';
import { GET as crmGet, POST as crmPost, PATCH as crmPatch } from '../app/api/crm/route';
import { GET as ruleGet, POST as rulePost } from '../app/api/followups/route';
import { GET as inboxGet } from '../app/api/productivity/route';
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
  let moved=await call(crmPatch,m,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH');assert.equal(moved.status,200);deal=moved.data;
  let snapshot=(await call(crmGet,admin)).data;let generated=snapshot.tasks.filter((t:any)=>t.targetId===deal.id);assert.equal(generated.length,1);assert.equal(generated[0].assigneeId,member.user);assert.equal(generated[0].dueDate,dueDate(new Date(),'Asia/Kolkata',2));
  // Actor/self assignment suppresses a notice; changing as Admin for a second entry creates one recipient notice.
  assert.equal((await call(inboxGet,m)).data.notifications.filter((n:any)=>n.taskId===generated[0].id).length,0);
  assert.equal((await call(crmPatch,m,{type:'deal',id:deal.id,version:1,stage:'Proposal'},'PATCH')).status,409);
  assert.equal((await call(crmPatch,m,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).status,200);
  assert.equal((await call(ruleGet,admin)).data.history.length,1);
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
  // Raise a real PostgreSQL error only for a fixture deal, leaving other inserts untouched.
  const failTaskInsertFor = (dealId: number) => db.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON tasks FOR EACH ROW WHEN (NEW.target_type = 'deal' AND NEW.target_id = ${dealId}) EXECUTE FUNCTION ${trigger}()`);
  await db.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fictional task insert failure'; END $$`);
  await failTaskInsertFor(deal.id);
  assert.equal((await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).status,503);
  assert.equal((await call(ruleGet,admin)).data.history.length,2);assert.equal((await call(crmGet,admin)).data.deals.find((d:any)=>d.id===deal.id).version,deal.version);
  await db.query(`DROP TRIGGER ${trigger} ON tasks`);
  rule=(await call(rulePost,admin,{...rule,title:'Recovered follow-up'})).data.rule;
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).data;
  assert.equal((await call(ruleGet,admin)).data.history.length,3);
  await call(rulePost,admin,{...rule,enabled:false});
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Discovery'},'PATCH')).data;
  deal=(await call(crmPatch,admin,{type:'deal',id:deal.id,version:deal.version,stage:'Proposal'},'PATCH')).data;
  assert.equal((await call(ruleGet,admin)).data.history.length,3);
  const createDeal = async (name: string, account = admin, companyId = company.id, personId = person.id) => {
   const result = await call(crmPost, account, { type:'deal', name, companyId, personId, stage:'Lead', owner:'Fictional owner', valueCents:0 });
   assert.equal(result.status, 201);
   return { id: result.data.id as number, version: result.data.version as number };
  };
  const first = await createDeal('Batch first'), second = await createDeal('Batch second');
  const stale = await createDeal('Batch stale'), invalid = await createDeal('Batch invalid'), unrelated = await createDeal('Batch unrelated');
  const differentCompany = (await call(crmPost, outsider, { type:'company', name:'Separate workspace' })).data;
  const differentPerson = (await call(crmPost, outsider, { type:'person', name:'Separate contact', companyId:differentCompany.id })).data;
  const foreign = await createDeal('Separate deal', outsider, differentCompany.id, differentPerson.id);
  assert.equal((await call(rulePost, admin, { ...input, name:'Lost follow-up', stage:'Lost' })).status, 200);
  const batch = (actor: Account, body: object, workspace = actor.workspace) =>
   call(crmPatch, actor, body, 'PATCH', workspace, '/api/crm?view=stage-batch');
  const latest = (actor: Account) => call(crmGet, actor, undefined, 'GET', actor.workspace, '/api/crm?view=latest-stage-batch');
  const records = [
   { ...first, lostReason:'Out of scope' }, { ...second, lostReason:'No budget' },
   { ...stale, lostReason:'Timing' }, { ...invalid, lostReason:' ' }, { ...foreign, lostReason:'Do not change' },
  ];
  const previewBody = { mode:'preview', stage:'Lost', records };
  assert.equal((await batch(v, previewBody)).status, 403);
  assert.equal((await batch(outsider, previewBody, admin.workspace)).status, 404);
  assert.equal((await batch(m, { ...previewBody, records:[first, first] })).status, 400);
  assert.equal((await batch(m, { ...previewBody, records:Array.from({ length:21 }, (_, i) => ({ id:i+1, version:1 })) })).status, 400);
  const before = (await call(crmGet, m)).data;
  const stageHistory = (workspace = admin.workspace) => db.query('select deal_id, to_stage, lost_reason from deal_stage_events where workspace_id=$1 order by id', [workspace]).then(result => result.rows);
  const dealState = (data: {deals: {id:number}[]; tasks: {targetType:string;targetId:number;title:string}[]}, id: number) => ({
   deal: data.deals.find(deal => deal.id === id),
   tasks: data.tasks.filter(task => task.targetType === 'deal' && task.targetId === id),
  });
  const foreignBefore = (await call(crmGet, outsider)).data;
  const foreignHistory = await stageHistory(outsider.workspace);
  const beforeHistory = await stageHistory();
  const preview = await batch(m, previewBody);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.results.map((result:{ status:string })=>result.status), ['eligible','eligible','eligible','blocked','blocked']);
  assert.match(preview.data.results[3].message, /Lost reason/);
  const foreignResult = { id:foreign.id, status:'blocked', message:'The record was not found.' };
  assert.deepEqual(preview.data.results[4], foreignResult);
  assert.deepEqual((await call(crmGet, m)).data, before);
  assert.deepEqual(await stageHistory(), beforeHistory);
  assert.equal((await latest(m)).data.receipt, null);
  assert.equal((await call(crmPatch, admin, { type:'deal', ...stale, owner:'New owner' }, 'PATCH')).status, 200);

  const confirmBody = { ...previewBody, mode:'confirm', batchId:randomUUID(),
   records: records.map(record => ({ ...record, approved:true })) };
  assert.equal((await batch(v, confirmBody)).status, 403);
  const [confirmed, replayed] = await Promise.all([batch(m, confirmBody), batch(m, confirmBody)]);
  assert.equal(confirmed.status, 200);
  assert.equal(replayed.status, 200);
  assert.deepEqual(replayed.data, confirmed.data);
  assert.deepEqual(confirmed.data.results.map((result:{ status:string })=>result.status), ['moved','moved','blocked','blocked','blocked']);
  assert.match(confirmed.data.results[2].message, /changed since/);
  assert.match(confirmed.data.results[3].message, /Lost reason/);
  assert.deepEqual(confirmed.data.results[4], foreignResult);
  assert.deepEqual((await latest(m)).data.receipt, confirmed.data);
  assert.equal((await latest(admin)).data.receipt, null);
  assert.equal((await latest(v)).status, 403);
  assert.equal((await batch(m, {...confirmBody, stage:'Won'})).status, 409);
  assert.deepEqual((await stageHistory()).slice(beforeHistory.length), [
   { deal_id:first.id, to_stage:'Lost', lost_reason:'Out of scope' },
   { deal_id:second.id, to_stage:'Lost', lost_reason:'No budget' },
  ]);
  const after = (await call(crmGet, m)).data;
  for (const row of [stale, invalid, unrelated]) assert.equal(after.deals.find((d:{id:number})=>d.id===row.id).stage, 'Lead');
  assert.deepEqual(dealState(after, invalid.id), dealState(before, invalid.id));
  assert.deepEqual((await call(crmGet, outsider)).data, foreignBefore);
  assert.deepEqual(await stageHistory(outsider.workspace), foreignHistory);
  for (const row of [first, second]) {
   assert.equal(after.tasks.filter((task:{title:string;targetId:number})=>task.title===input.title&&task.targetId===row.id).length, 1);
  }

  const faulted = await createDeal('Batch task insert fault'), peer = await createDeal('Batch peer after fault');
  const faultRecords = [faulted, peer].map(record => ({ ...record, lostReason:'Timing', approved:true }));
  const faultPreview = await batch(m, { ...previewBody, records:faultRecords });
  assert.equal(faultPreview.status, 200);
  assert.deepEqual(faultPreview.data.results.map((result:{status:string})=>result.status), ['eligible','eligible']);
  const faultConfirm = { ...confirmBody, batchId:randomUUID(), records:faultRecords };
  const faultBefore = (await call(crmGet, m)).data;
  const faultHistory = await stageHistory();
  const followupHistory = (await call(ruleGet, admin)).data.history;
  await failTaskInsertFor(faulted.id);
  const faultResult = await batch(m, faultConfirm);
  assert.equal(faultResult.status, 200);
  assert.deepEqual(faultResult.data.results.map(({id,status}:{id:number;status:string})=>({id,status})), [
   { id:faulted.id, status:'blocked' }, { id:peer.id, status:'moved' },
  ]);
  assert.match(faultResult.data.results[0].message, /stage change could not be saved/);
  const faultAfter = (await call(crmGet, m)).data;
  assert.deepEqual(dealState(faultAfter, faulted.id), dealState(faultBefore, faulted.id));
  const peerAfter = faultAfter.deals.find((deal:{id:number})=>deal.id===peer.id);
  assert.equal(peerAfter.stage, 'Lost');
  assert.equal(peerAfter.version, peer.version + 1);
  assert.deepEqual(dealState(faultAfter, peer.id).tasks.map(task=>task.title), [input.title]);
  const historyAfterFault = await stageHistory();
  assert.deepEqual(historyAfterFault, [...faultHistory, { deal_id:peer.id, to_stage:'Lost', lost_reason:'Timing' }]);
  const followupAfterFault = (await call(ruleGet, admin)).data.history;
  assert.deepEqual(followupAfterFault.map(({dealId}:{dealId:number})=>dealId), [peer.id, ...followupHistory.map(({dealId}:{dealId:number})=>dealId)]);

  await db.query(`DROP TRIGGER ${trigger} ON tasks`);
  const faultReplay = await batch(m, faultConfirm);
  assert.equal(faultReplay.status, 200);
  assert.deepEqual(faultReplay.data, faultResult.data);
  assert.deepEqual((await latest(m)).data.receipt, faultResult.data);
  assert.deepEqual((await call(crmGet, m)).data, faultAfter);
  assert.deepEqual(await stageHistory(), historyAfterFault);
  assert.deepEqual((await call(ruleGet, admin)).data.history, followupAfterFault);
  assert.equal(dueDate(new Date('2026-03-08T04:30:00Z'),'America/New_York',1),'2026-03-08');assert.equal(dueDate(new Date('2026-03-08T04:30:00Z'),'Asia/Kolkata',1),'2026-03-09');
  console.log('Follow-ups passed: persisted rule/task/history, roles/isolation, fixed identity, timezone/DST, no-op/replay/re-entry, notices, stale rule, downgraded assignee, task-failure rollback/recovery and disable, batch validation, row rollback and replay.');
 } finally {
  await db.query(`DROP TRIGGER IF EXISTS ${trigger} ON tasks`);await db.query(`DROP FUNCTION IF EXISTS ${trigger}()`);
  for(const a of accounts){
   await db.query('delete from crm_followup_executions where workspace_id=$1',[a.workspace]);await db.query('delete from crm_followup_rules where workspace_id=$1',[a.workspace]);
   for(const table of ['crm_notifications','crm_record_lifecycle_events','record_changes','deal_stage_events','notes','tasks','crm_workspace_seeds','crm_lists','crm_custom_fields'])await db.query(`delete from ${table} where workspace_id=$1`,[a.workspace]);
   await db.query('delete from deals where workspace_id=$1',[a.workspace]);await db.query('delete from people where workspace_id=$1',[a.workspace]);await db.query('delete from companies where workspace_id=$1',[a.workspace]);await db.query('delete from crm_memberships where workspace_id=$1',[a.workspace]);await db.query('delete from crm_workspaces where id=$1',[a.workspace]);
  }
  for(const a of accounts){await db.query('delete from crm_sessions where user_id=$1',[a.user]);await db.query('delete from crm_users where id=$1',[a.user]);}
  await db.end();
 }
}
main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
