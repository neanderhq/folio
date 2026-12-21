import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {Client} from 'pg';
import {drizzle} from 'drizzle-orm/node-postgres';
import {migrate} from 'drizzle-orm/node-postgres/migrator';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';import{tmpdir}from'node:os';
import {POST as authPost,GET as authGet}from'../app/api/auth/route';
import {GET as crmGet}from'../app/api/crm/route';
import {GET as dealHistoryGet}from'../app/api/deals/history/route';
import{fixtureToken}from'./support/auth-fixture';
import{tenantAuth}from'../server/managed-identity';
async function main(){
 assert(process.env.FOLIO_UPGRADE_EMPTY_DATABASE==='1','Explicit empty disposable upgrade database required');
 const db=new Client({connectionString:process.env.DATABASE_URL});await db.connect();const dir=mkdtempSync(join(tmpdir(),'folio-historical-migrations-'));let uid='';
 try{
  assert.equal((await db.query("select count(*)::int n from pg_tables where schemaname='public'")).rows[0].n,0,'Upgrade test never resets an existing database');
  const journal=JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8'));
  mkdirSync(join(dir,'meta'));
  const migrateThrough=async(idx:number)=>{
   const entries=journal.entries.filter((e:{idx:number})=>e.idx<=idx);
   writeFileSync(join(dir,'meta/_journal.json'),JSON.stringify({...journal,entries}));
   for(const e of entries)copyFileSync('drizzle/'+e.tag+'.sql',join(dir,e.tag+'.sql'));
   await migrate(drizzle(db),{migrationsFolder:dir});
  };
  await migrateThrough(14);
  const user=randomUUID(),workspace=randomUUID(),email='legacy-'+randomUUID()+'@example.test',session=randomBytes(32).toString('base64url');
  await db.query('insert into crm_users(id,email,password_hash)values($1,$2,$3)',[user,email,'historical-password-hash-is-not-authentication']);await db.query('insert into crm_workspaces(id,name)values($1,$2)',[workspace,'Historical Cedar']);await db.query("insert into crm_memberships(workspace_id,user_id,role)values($1,$2,'Admin')",[workspace,user]);await db.query("insert into crm_sessions(user_id,token_hash,expires_at)values($1,$2,now()+interval '1day')",[user,createHash('sha256').update(session).digest('hex')]);
  const company=(await db.query("insert into companies(workspace_id,name,domain)values($1,'Historical Cedar','historical.example.test')returning id",[workspace])).rows[0].id;const person=(await db.query("insert into people(workspace_id,name,email,company_id)values($1,'Historical Mira','mira@example.test',$2)returning id",[workspace,company])).rows[0].id;const deal=(await db.query("insert into deals(workspace_id,name,company_id,person_id,owner,value_cents,currency)values($1,'Historical renewal',$2,$3,'Mira',12345,'USD')returning id",[workspace,company,person])).rows[0].id;
  await db.query("update deals set stage='Discovery' where id=$1",[deal]);
  await db.query("insert into deal_stage_events(workspace_id,deal_id,from_stage,to_stage) values($1,$2,'Lead','Discovery')",[workspace,deal]);
  const earlierDealIds: number[] = [];
  let survivor = deal;
  for (const name of ['Historical merged deal', 'Historical original deal']) {
   const { rows: [earlier] } = await db.query<{ id: number }>(`
     INSERT INTO deals (workspace_id, name, company_id, person_id, owner, deleted_at, merged_into_id)
     VALUES ($1, $2, $3, $4, 'Mira', now(), $5) RETURNING id
   `, [workspace, name, company, person, survivor]);
   await db.query(`INSERT INTO deal_stage_events (workspace_id, deal_id, from_stage, to_stage, lost_reason)
     VALUES ($1, $2, 'Discovery', 'Lost', 'Fictional legacy loss reason')`, [workspace, earlier.id]);
   await db.query(`INSERT INTO crm_record_lifecycle_events (workspace_id, actor_id, record_type, record_id, action, details)
     VALUES ($1, $2, 'deal', $3, 'merge', jsonb_build_object('targetId', $4::integer))`, [workspace, user, earlier.id, survivor]);
   survivor = earlier.id;
   earlierDealIds.push(earlier.id);
  }
  await db.query("insert into notes(workspace_id,target_type,target_id,body)values($1,'company',$2,'Historical context')",[workspace,company]);await db.query("insert into tasks(workspace_id,target_type,target_id,title,assignee_id)values($1,'deal',$2,'Historical follow-up',$3)",[workspace,deal,user]);
  const field=(await db.query("insert into crm_custom_fields(workspace_id,object_type,name,kind)values($1,'deal','Fit score','number')returning id",[workspace])).rows[0].id;await db.query("insert into crm_custom_values(field_id,workspace_id,record_id,value)values($1,$2,$3,'0')",[field,workspace,deal]);
  const list=(await db.query("insert into crm_lists(workspace_id,creator_id,name,object_type,visibility)values($1,$2,'Historical pipeline','deal','shared')returning id",[workspace,user])).rows[0].id;await db.query("insert into crm_list_entries(list_id,record_id)values($1,$2)",[list,deal]);await db.query("insert into crm_list_views(list_id,name,kind,config)values($1,'Historical view','table',$2)",[list,JSON.stringify({filter:'all',sort:'name',columns:['name']})]);
  const connection=(await db.query("insert into crm_mail_connections(workspace_id,user_id,mailbox,tokens)values($1,$2,'private@example.test','fictional encrypted-token fixture')returning id",[workspace,user])).rows[0].id;await db.query("insert into crm_mail_messages(connection_id,provider_id,payload,seen_generation)values($1,'historical-message','fictional encrypted-body fixture',$2)",[connection,randomUUID()]);
  const tables=['companies','people','deals','notes','tasks','crm_custom_fields','crm_custom_values','crm_lists','crm_list_entries','crm_list_views','crm_memberships','crm_mail_connections','crm_mail_messages'];const snapshot=async()=>{const result:Record<string,unknown>={};for(const t of tables){
    const addedColumns=t==='tasks' ? " - 'archived_at' - 'archived_by'" : t==='deals' ? " - 'team_id'" : '';
    result[t]=(await db.query(`select to_jsonb(t) - 'cancelled_at' - 'intake_restricted' - 'pipeline_id'${addedColumns} as value from ${t} t order by value`)).rows.map(r=>r.value);
  }return result};const before=await snapshot();
  await migrateThrough(17);
  assert.equal((await db.query("select count(*)::int n from crm_account_email_limits")).rows[0].n,0);
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query('select count(*)::int n from crm_sessions')).rows[0].n,0);

  // Seed intake 0017 rows with the original transaction defaults before the backfill.
  const intakeWorkspace=randomUUID();
  await db.query("insert into crm_workspaces(id,name) values($1,'Legacy intake fixture')",[intakeWorkspace]);
  const reusedCompany=(await db.query("insert into companies(workspace_id,name) values($1,'Existing clinic') returning id",[intakeWorkspace])).rows[0].id;
  const reusedPerson=(await db.query("insert into people(workspace_id,name,company_id) values($1,'Existing contact',$2) returning id",[intakeWorkspace,reusedCompany])).rows[0].id;
  const seedIntake=async(companyId?:number,personId?:number)=>{
   await db.query('begin');
   try {
    companyId??=(await db.query("insert into companies(workspace_id,name) values($1,'New clinic') returning id",[intakeWorkspace])).rows[0].id;
    personId??=(await db.query("insert into people(workspace_id,name,company_id) values($1,'New contact',$2) returning id",[intakeWorkspace,companyId])).rows[0].id;
    const dealId=(await db.query("insert into deals(workspace_id,name,company_id,person_id,owner) values($1,'Legacy intake',$2,$3,'Clinic owner') returning id",[intakeWorkspace,companyId,personId])).rows[0].id;
    const taskId=(await db.query("insert into tasks(workspace_id,target_type,target_id,title,assignee_id) values($1,'deal',$2,'Legacy intake reminder',$3) returning id",[intakeWorkspace,dealId,user])).rows[0].id;
    await db.query("insert into crm_lead_intakes(workspace_id,submitted_by,request_id,fingerprint,deal_id,task_id) values($1,$2,$3,'fixture',$4,$5)",[intakeWorkspace,user,randomUUID(),dealId,taskId]);
    await db.query('commit');
    return {companyId,personId,dealId};
   } catch(error) {
    await db.query('rollback');
    throw error;
   }
  };
  const created=await seedIntake();
  const reused=await seedIntake(reusedCompany,reusedPerson);
  const beforeVisibility=await snapshot();
  await migrate(drizzle(db),{migrationsFolder:'drizzle'});
  assert.deepEqual(await snapshot(),beforeVisibility);
  assert.equal((await db.query("select count(*)::int n from deals where team_id is not null")).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from crm_sales_teams')).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int n from crm_note_imports')).rows[0].n,0);
  const historicalIntake = await db.query('select assigned_owner_id, routing_reason from crm_lead_intakes where deal_id=$1',[created.dealId]);
  assert.deepEqual(historicalIntake.rows, [{ assigned_owner_id: null, routing_reason: null }]);

  assert.equal((await db.query("select count(*)::int n from tasks where archived_at is not null or archived_by is not null")).rows[0].n,0);
  for(const [table,expected] of [['companies',[created.companyId]],['people',[created.personId]],['deals',[created.dealId,reused.dealId]]] as const){
   const restricted=await db.query(`select id from ${table} where intake_restricted order by id`);
   assert.deepEqual(restricted.rows.map(row=>row.id),expected);
  }
  const origin=process.env.FOLIO_APP_URL||'http://localhost';const request=(body?:object,cookie='')=>new Request(origin+'/api/auth',{method:body?'POST':'GET',headers:{origin,cookie,'content-type':'application/json','x-workspace-id':workspace},body:body?JSON.stringify(body):undefined});
  assert.equal((await authGet(request(undefined,'ledger_session='+session))).status,401);
  const identity=await tenantAuth().createUser({email,password:'Fictional migration1234!',emailVerified:false});uid=identity.uid;let token=await fixtureToken(email,'Fictional migration1234!');assert.equal((await authPost(request({action:'session',idToken:token}))).status,403);assert.equal((await db.query('select provider_uid from crm_users where id=$1',[user])).rows[0].provider_uid,null);
  await tenantAuth().updateUser(uid,{emailVerified:true});token=await fixtureToken(email,'Fictional migration1234!');const linked=await authPost(request({action:'session',idToken:token}));assert.equal(linked.status,200);const cookie=linked.headers.get('set-cookie')!.split(';')[0],me=await(await authGet(request(undefined,cookie))).json();assert.equal(me.user.id,user);assert.equal(me.workspaces[0].id,workspace);assert.equal(me.workspaces[0].role,'Admin');
  const profile=(await db.query('select provider_uid,password_hash from crm_users where id=$1',[user])).rows[0];assert.equal(profile.provider_uid,uid);assert.equal(profile.password_hash,null);assert.deepEqual(await snapshot(),beforeVisibility);
  await db.query("update crm_users set provider_uid='already-bound-other-uid' where id=$1",[user]);assert.equal((await authPost(request({action:'session',idToken:token}))).status,409);await db.query('update crm_users set provider_uid=$1 where id=$2',[uid,user]);
  await migrate(drizzle(db),{migrationsFolder:'drizzle'});assert.deepEqual(await snapshot(),beforeVisibility);const reopened=await crmGet(request(undefined,cookie));assert.equal(reopened.status,200);const data=await reopened.json();assert.equal(data.companies[0].id,company);assert.equal(data.people[0].id,person);assert.equal(data.deals[0].valueCents,12345);assert.equal(data.deals[0].pipelineId,'default');assert.equal(data.deals[0].stage,'Discovery');assert.equal(data.pipelines[0].id,'default');
  assert.deepEqual((await db.query('select from_stage,to_stage from deal_stage_events where deal_id=$1',[deal])).rows,[{from_stage:'Lead',to_stage:'Discovery'}]);assert.equal(data.tasks[0].assigneeId,user);assert.equal(data.tasks[0].cancelledAt,null);assert.equal(data.tasks[0].archivedAt,null);assert.equal(data.tasks[0].archivedBy,null);assert.equal(data.notes[0].body,'Historical context');
  const history = await dealHistoryGet(new Request(origin + '/api/deals/history?dealId=' + deal, {
   headers: { cookie, 'x-workspace-id': workspace },
  }));
  assert.equal(history.status, 200);
  const historyPage = await history.json();
  assert.equal(historyPage.historyIncomplete, true);
  assert.equal(historyPage.nextCursor, null);
  assert.deepEqual(historyPage.mergedEvents.map((event: { dealId: number; lostReason: string }) => [event.dealId, event.lostReason]),
   earlierDealIds.map(id => [id, 'Fictional legacy loss reason']));
  console.log('Historical migrations preserve linked CRM records, transitive deal history, tasks, fields, list views and private mail. Legacy session invalidation, native account linking, intake visibility and repeat migration pass.');
 }finally{if(uid)await tenantAuth().deleteUser(uid);await db.end();rmSync(dir,{recursive:true,force:true})}
}
void main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
