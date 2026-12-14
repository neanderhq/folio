import assert from 'node:assert/strict';
import { randomUUID,createHash } from 'node:crypto';
import { Client } from 'pg';
import { POST as authPost, GET as authGet } from '../app/api/auth/route';
import { GET as invitesGet, POST as invitesPost } from '../app/api/invitations/route';
import { GET as crmGet, POST as crmPost } from '../app/api/crm/route';
import { fixtureToken } from './support/auth-fixture';
import { tenantAuth } from '../server/managed-identity';
const origin=process.env.FOLIO_APP_URL||'http://localhost';type Handler=(r:Request)=>Promise<Response>;type Actor={cookie:string;id:string;email:string;workspace:string;uid:string};
async function call(handler:Handler,actor?:Actor,body?:object,token?:string){const r=await handler(new Request(origin+'/api/test'+(token?'?token='+token:''),{method:body?'POST':'GET',headers:{...(body?{origin,'content-type':'application/json'}:{}),...(actor?{cookie:actor.cookie,'x-workspace-id':actor.workspace}:{})},body:body?JSON.stringify(body):undefined}));return {status:r.status,data:await r.json(),response:r}}
async function main(){
 const db=new Client({connectionString:process.env.DATABASE_URL});await db.connect();const tag=randomUUID(),actors:Actor[]=[],workspaceIds:string[]=[];
 const emailState=async(mode:string)=>{await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/control',{method:'POST',body:JSON.stringify({mode})})};
 async function actor(label:string,workspace=false){const email=`${label}-${tag}@example.test`,idToken=await fixtureToken(email,'Fictional password1234!',true),identity=await tenantAuth().verifyIdToken(idToken),r=await call(authPost,undefined,{action:'session',idToken});assert.equal(r.status,200);const cookie=r.response.headers.get('set-cookie')!.split(';')[0],me=await call(authGet,{cookie,workspace:''}as Actor);const a={cookie,id:me.data.user.id,email,workspace:'',uid:identity.uid};actors.push(a);assert.deepEqual(me.data.workspaces,[]);if(workspace){const w=await call(authPost,a,{action:'createWorkspace',name:'Cedar onboarding '+label});assert.equal(w.status,201);a.workspace=w.data.workspace.id;workspaceIds.push(a.workspace)}return a}
 async function invite(admin:Actor,target:Actor,role='Member',status=201){const r=await call(invitesPost,admin,{action:'invite',email:target.email,role});assert.equal(r.status,status,JSON.stringify(r.data));return {r,id:r.data.invitation?.id||r.data.id,token:r.data.inviteUrl?new URL(r.data.inviteUrl).searchParams.get('invite')!:'',url:r.data.inviteUrl}}
 try{
  const admin=await actor('admin',true),member=await actor('member'),viewer=await actor('viewer'),outsider=await actor('outsider',true);
  assert.equal((await call(authPost,undefined,{action:'register',email:admin.email,password:'old-password',workspaceName:'Legacy'})).status,400,'Custom password registration must not ship');
  assert.equal((await call(authPost,undefined,{action:'login',email:admin.email,password:'old-password'})).status,400);
  assert.equal((await call(authPost,undefined,{action:'session',idToken:'fabricated'})).status,401);
  const empty=await call(crmGet,admin);assert.equal(empty.status,200);assert.deepEqual(empty.data.companies,[]);
  assert.equal((await call(authPost,admin,{action:'createWorkspace',name:'   '})).status,400);
  const c=await call(crmPost,admin,{type:'company',name:'Cedar Onboarding',domain:'cedar.example.test'});assert.equal(c.status,201);
  const person=await call(crmPost,admin,{type:'person',companyId:c.data.id,name:'Mira Cedar',email:'mira@example.test'});assert.equal(person.status,201);
  const first=await invite(admin,member);const pending=await call(invitesGet,admin);assert.equal(pending.data.invitations[0].delivery,'accepted');
  const stored=(await db.query('select token_hash from crm_invitations where id=$1',[first.id])).rows[0].token_hash;assert.equal(stored,createHash('sha256').update(first.token).digest('hex'));assert.notEqual(stored,first.token);
  const messages=await (await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/messages')).json();const sent=messages.find((m:any)=>m.input.Destination.ToAddresses[0]===member.email);assert(sent);assert(sent.input.Content.Simple.Body.Text.Data.includes(first.url));assert(sent.input.Content.Simple.Body.Text.Data.includes('as Member'));assert(sent.input.Content.Simple.Body.Html.Data.includes(first.url));assert(sent.input.Content.Simple.Body.Html.Data.includes('Review invitation'));
  assert.equal((await call(invitesGet,undefined,undefined,first.token)).status,200,'Preview must not consume');
  await invite(admin,member,'Member',409);
  assert.equal((await call(invitesPost,outsider,{action:'accept',token:first.token})).status,403);
  assert.equal((await call(invitesPost,outsider,{action:'resend',id:first.id})).status,404);
  const joined=await Promise.all([call(invitesPost,member,{action:'accept',token:first.token}),call(invitesPost,member,{action:'accept',token:first.token})]);assert(joined.every(x=>x.status===200));member.workspace=admin.workspace;
  assert.equal((await db.query('select count(*)::int n from crm_memberships where user_id=$1 and workspace_id=$2',[member.id,admin.workspace])).rows[0].n,1);
  assert.equal((await call(authGet,member)).data.workspaces.length,1,'Invitee never creates a workspace');
  assert.equal((await call(invitesPost,member,{action:'invite',email:viewer.email,role:'Admin'})).status,403);
  const note=await call(crmPost,member,{type:'note',targetType:'person',targetId:person.data.id,body:'First colleague note'});assert.equal(note.status,201);
  assert((await call(crmGet,admin)).data.notes.some((n:any)=>n.id===note.data.id));
  const v=await invite(admin,viewer,'Viewer');
  await db.query('begin');
  let requests: ReturnType<typeof call>[] = [];
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    // Hold the same workspace lock mode PostgreSQL uses for a membership FK check.
    const locked = await db.query('select id from crm_workspaces where id=$1 for key share', [admin.workspace]);
    assert.equal(locked.rowCount, 1);
    requests = [
      call(authPost, admin, { action: 'setMember', email: member.email, role: 'Viewer' }),
      call(invitesPost, viewer, { action: 'accept', token: v.token }),
    ];
    const [changed, accepted] = await Promise.race([
      Promise.all(requests),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Role change and acceptance must finish while the workspace key-share lock is held.')), 10_000);
      }),
    ]);
    assert.equal(changed.status, 200, 'The Admin can change a role while the workspace key-share lock is held');
    assert.equal(accepted.status, 200, 'The verified invitee can join during the role change');
    assert.equal(accepted.data.workspaceId, admin.workspace);
  } finally {
    clearTimeout(deadline);
    await db.query('rollback');
    await Promise.allSettled(requests);
  }
  viewer.workspace=admin.workspace;
  const { rows: joinedRoles } = await db.query(
    'select user_id, role from crm_memberships where workspace_id=$1', [admin.workspace],
  );
  assert.deepEqual(new Map(joinedRoles.map(row => [row.user_id, row.role])), new Map([
    [admin.id, 'Admin'], [member.id, 'Viewer'], [viewer.id, 'Viewer'],
  ]));
  const { rows: [acceptedInvitation] } = await db.query(
    'select accepted_by, accepted_at from crm_invitations where id=$1', [v.id],
  );
  assert.equal(acceptedInvitation.accepted_by, viewer.id);
  assert.ok(acceptedInvitation.accepted_at);
  assert.equal((await call(crmGet,viewer)).status,200);assert.equal((await call(crmPost,viewer,{type:'note',targetType:'person',targetId:person.data.id,body:'Denied'})).status,403);assert.equal((await call(invitesGet,viewer)).status,403);
  assert.equal((await call(authPost,admin,{action:'setMember',email:admin.email,role:'Viewer'})).status,409,'Cannot remove last admin');
  assert.equal((await call(invitesPost,member,{action:'accept',token:first.token})).status,200);assert.equal((await db.query('select role from crm_memberships where user_id=$1 and workspace_id=$2',[member.id,admin.workspace])).rows[0].role,'Viewer','Replay must not restore old role');
  const rotated=await invite(admin,outsider);const resend=await call(invitesPost,admin,{action:'resend',id:rotated.id});assert.equal(resend.status,201);const newToken=new URL(resend.data.inviteUrl).searchParams.get('invite')!;assert.notEqual(rotated.token,newToken);const resentMessages=await(await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/messages')).json();const resent=resentMessages.filter((m:any)=>m.input.Destination.ToAddresses[0]===outsider.email).at(-1).input.Content.Simple.Body;assert(resent.Html.Data.includes(resend.data.inviteUrl)&&resent.Text.Data.includes(resend.data.inviteUrl));assert(!resent.Html.Data.includes(rotated.token),'Intentional resend uses the new link, not the rotated token');assert.equal((await call(invitesPost,outsider,{action:'accept',token:rotated.token})).status,410);
  assert.equal((await call(invitesPost,admin,{action:'revoke',id:rotated.id})).status,200);assert.equal((await call(invitesPost,outsider,{action:'accept',token:newToken})).status,410);
  const expired=await invite(admin,outsider);await db.query("update crm_invitations set expires_at=now()-interval '1second' where id=$1",[expired.id]);assert.equal((await call(invitesPost,outsider,{action:'accept',token:expired.token})).status,410);
  await emailState('uncertain');const uncertain=await invite(admin,outsider,'Member',503);assert.equal((await call(invitesGet,admin)).data.invitations.find((i:any)=>i.id===uncertain.id).delivery,'unknown');assert(uncertain.token);assert.equal((await call(invitesPost,outsider,{action:'accept',token:uncertain.token})).status,200,'Uncertain delivery does not consume or erase valid invite');
  await emailState('success');const unconfigured=process.env.NEANDER_EMAIL_FROM;delete process.env.NEANDER_EMAIL_FROM;assert.equal((await call(invitesGet,admin)).data.emailConfigured,false);assert.equal((await call(invitesPost,admin,{action:'invite',email:'not-created@example.test',role:'Member'})).status,503);process.env.NEANDER_EMAIL_FROM=unconfigured;
  await tenantAuth().updateUser(viewer.uid,{disabled:true});assert.equal((await call(crmGet,viewer)).status,401);await tenantAuth().updateUser(viewer.uid,{disabled:false});
  await db.query('update crm_sessions set auth_time=auth_time-3600 where user_id=$1',[member.id]);await tenantAuth().revokeRefreshTokens(member.uid);assert.equal((await call(crmGet,member)).status,401);
  const unverified=await tenantAuth().createUser({email:'unverified-'+tag+'@example.test',password:'Fictional password1234!',emailVerified:false});const token=await fixtureToken(unverified.email!,'Fictional password1234!');assert.equal((await call(authPost,undefined,{action:'session',idToken:token})).status,403);await tenantAuth().deleteUser(unverified.uid);
  console.log('Company onboarding: empty first admin, linked company/contact, native identity, SES payload, direct colleague note/reopen, Viewer/tenant boundaries, last admin, token hash/preview/rotation/revoke/expiry/replay/concurrent accept, uncertain delivery, missing config, verification/disable/revocation passed.');
 }finally{await emailState('success');for(const w of workspaceIds){for(const t of ['crm_invitations','crm_notifications','record_changes','tasks','notes','deal_stage_events','deals','people','companies','crm_workspace_seeds','crm_memberships'])await db.query(`delete from ${t} where workspace_id=$1`,[w]);await db.query('delete from crm_workspaces where id=$1',[w])}for(const a of actors){await db.query('delete from crm_sessions where user_id=$1',[a.id]);await db.query('delete from crm_users where id=$1',[a.id]);await tenantAuth().deleteUser(a.uid)}await db.end()}
}
void main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
