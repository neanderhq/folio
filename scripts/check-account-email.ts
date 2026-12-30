import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {Client} from 'pg';
import {POST} from '../app/api/account-email/route';
import {POST as sessionPost} from '../app/api/auth/route';
import {tenantAuth} from '../server/managed-identity';
import {fixtureToken} from './support/auth-fixture';
const origin=process.env.FOLIO_APP_URL!;
const host=process.env.FIREBASE_AUTH_EMULATOR_HOST!;
const nativeBase=`http://${host}/identitytoolkit.googleapis.com/v1`;
async function native(operation:string,body:object){const r=await fetch(`${nativeBase}/accounts:${operation}?key=fictional`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...body,tenantId:process.env.NEANDER_AUTH_TENANT_ID})});return {response:r,body:await r.json()}}
async function main(){
 assert(process.env.FOLIO_TEST_PROVIDERS==='1'&&process.env.NEANDER_AUTH_ACCOUNT_LINK_URL,'Official native test providers required');
 const db=new Client({connectionString:process.env.DATABASE_URL});await db.connect();
 const email=`mail-${randomUUID()}@example.test`,password='Fictional account1234!',uids:string[]=[];
 const call=async(body:object,status=200,requestOrigin=origin)=>{const r=await POST(new Request(origin+'/api/account-email',{method:'POST',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(body)}));assert.equal(r.status,status,await r.clone().text());assert.equal(r.headers.get('cache-control'),'no-store');return r.json()};
 const messages=async()=>await(await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/messages')).json();
 const control=async(change:object={})=>await(await fetch(`http://${host}/__folio_account_link_control`,{method:'POST',body:JSON.stringify(change)})).json();
 const ses=async(mode='success')=>{await fetch(process.env.FOLIO_TEST_SES_ENDPOINT+'/control',{method:'POST',body:JSON.stringify({mode})})};
 const resetLimit=async(purpose:string,recipient=email)=>{await db.query('delete from crm_account_email_limits where key=$1',[createHash('sha256').update(purpose+':'+recipient).digest('hex')])};
 const action=(payload:any,purpose:string)=>{const simple=payload.input.Content.Simple;assert(simple.Body.Html.Data.includes('Neander CRM'));assert.equal(simple.Subject.Data,purpose==='verify'?'Verify your email for Neander CRM':'Reset your Neander CRM password');assert(simple.Body.Text.Data.includes(email));const raw=simple.Body.Text.Data.match(/https?:\/\/[^\s]+/)![0],url=new URL(raw);assert.equal(url.origin,origin);assert.equal(url.pathname,'/auth/action');assert.equal(url.searchParams.get('mode'),purpose==='verify'?'verifyEmail':'resetPassword');assert(simple.Body.Html.Data.includes(raw.replaceAll('&','&amp;')));return url.searchParams.get('oobCode')!};
 try{
  const registered=await native('signUp',{email,password,returnSecureToken:true});assert.equal(registered.response.status,200);uids.push(registered.body.localId);let token=registered.body.idToken;
  assert.equal((await native('sendOobCode',{requestType:'VERIFY_EMAIL',idToken:token})).response.status,403,'Broad provider template authority must be unavailable');
  await call({purpose:'verify',idToken:token},403,'https://foreign.example.test');
  await call({purpose:'verify',idToken:'invalid'},401);
  await call({purpose:'verify',idToken:token,email:'other@example.test'},400);
  await call({purpose:'verify',idToken:token,invite:'https://evil.example'},400);
  const realTenant=process.env.NEANDER_AUTH_TENANT_ID;process.env.NEANDER_AUTH_TENANT_ID='foreign-fictional';await call({purpose:'verify',idToken:token},401);process.env.NEANDER_AUTH_TENANT_ID=realTenant;
  const start=(await messages()).length;
  await call({purpose:'verify',idToken:token});assert.equal((await messages()).length,start+1);let code=action((await messages()).at(-1),'verify');
  const verified=await native('update',{oobCode:code});assert.equal(verified.response.status,200);assert.equal((await native('update',{oobCode:code})).response.status,400,'Consumed code cannot be replayed');
  token=await fixtureToken(email,password);assert.deepEqual(await call({purpose:'verify',idToken:token}),{status:'already_verified'});assert.equal((await messages()).length,start+1);
  const session=await sessionPost(new Request(origin+'/api/auth',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({action:'session',idToken:token})}));assert.equal(session.status,200);assert(session.headers.get('set-cookie')?.includes('ledger_session='));
  await call({purpose:'reset',email:email.toUpperCase()});code=action((await messages()).at(-1),'reset');
  const wrongTenant=await fetch(`${nativeBase}/accounts:resetPassword?key=fictional`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({oobCode:code,newPassword:'Fictional changed1234!',tenantId:'foreign-fictional'})});assert.equal(wrongTenant.status,400);
  const reset=await native('resetPassword',{oobCode:code,newPassword:'Fictional changed1234!'});assert.equal(reset.response.status,200);assert.equal((await native('resetPassword',{oobCode:code,newPassword:'Fictional changed1234!'})).response.status,400);assert.equal((await native('signInWithPassword',{email,password,returnSecureToken:true})).response.status,400);await fixtureToken(email,'Fictional changed1234!');
  const count=(await messages()).length;
  assert.deepEqual(await call({purpose:'reset',email:'missing-'+randomUUID()+'@example.test'}),{status:'requested'});assert.equal((await messages()).length,count,'Unknown reset must not fabricate a message');
  await resetLimit('reset');await control({mode:'denied'});const deniedBefore=await control();assert.deepEqual(await call({purpose:'reset',email}),{status:'requested'});assert.equal((await control()).requests,deniedBefore.requests+1);assert.equal((await messages()).length,count);
  await control({mode:'ready'});await resetLimit('reset');await ses('uncertain');const uncertainBefore=await control();await call({purpose:'reset',email});assert.equal((await control()).requests,uncertainBefore.requests+1);assert.equal((await messages()).length,count+1,'Uncertain send is one attempt; no SDK replay');await ses();
  await resetLimit('reset');for(let i=0;i<3;i++)await call({purpose:'reset',email});const capped=(await messages()).length,requests=(await control()).requests;await call({purpose:'reset',email});assert.equal((await messages()).length,capped);assert.equal((await control()).requests,requests,'Throttled reset must not issue or send');
  const persisted=await db.query('select attempts from crm_account_email_limits where key=$1',[createHash('sha256').update('reset:'+email).digest('hex')]);assert.equal(persisted.rows[0].attempts,4);
  await db.query("update crm_account_email_limits set window_started_at=now()-interval '16 minutes' where key=$1",[createHash('sha256').update('reset:'+email).digest('hex')]);await call({purpose:'reset',email});assert.equal((await messages()).length,capped+1,'Expired window permits explicit recovery');
  const binding=process.env.NEANDER_AUTH_ACCOUNT_LINK_URL;delete process.env.NEANDER_AUTH_ACCOUNT_LINK_URL;await call({purpose:'reset',email},503);process.env.NEANDER_AUTH_ACCOUNT_LINK_URL=binding;
  const fresh=await native('signUp',{email:'unverified-'+email,password,returnSecureToken:true});uids.push(fresh.body.localId);await control({mode:'denied'});const before=await control();await call({purpose:'verify',idToken:fresh.body.idToken},503);assert.equal((await control()).requests,before.requests+1);await control({mode:'malformed'});await call({purpose:'verify',idToken:fresh.body.idToken},503);await control({mode:'uncertain'});await call({purpose:'verify',idToken:fresh.body.idToken},503);await control({mode:'ready'});await call({purpose:'verify',idToken:fresh.body.idToken},429);
  console.log('Account mail passed: native narrow workload code + actual SES HTML/plain, explicit verification/reset/replay and wrong-tenant denials, verified session, generic reset privacy, persisted throttles/recovery, scoped origin, no direct provider authority/fallback and no uncertain retry.');
 }finally{await control({mode:'ready'});await ses();for(const uid of uids)await tenantAuth().deleteUser(uid);await db.query('delete from crm_sessions where user_id in (select id from crm_users where email=$1)',[email]);await db.query('delete from crm_users where email=$1',[email]);await db.end()}
}
void main().then(()=>process.exit(0),error=>{console.error(error);process.exit(1)});
