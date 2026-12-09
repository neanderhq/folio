import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {AccessError} from './access-error';
import {accountActionCode,accountLinkConfiguration} from './account-links';
import {getDb} from './db';
import {tenantAuth,authConfiguration} from './managed-identity';
import {emailConfiguration,sendAccountEmail} from './invitation-email';
import {publicOrigin} from './runtime-origin';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export function accountEmailAddress(value:unknown){
 if(typeof value!=='string')throw new AccessError('Enter a valid email.',400);
 const email=value.trim().toLowerCase();
 if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))throw new AccessError('Enter a valid email.',400);
 return email;
}
async function allowed(purpose:string,email:string){
 return getDb().transaction(async tx=>{
  for(const [key,max] of [[digest('project:'+purpose),60],[digest(purpose+':'+email),3]] as const){
   const result=await tx.execute<{attempts:number}>(sql`insert into crm_account_email_limits (key) values (${key}) on conflict (key) do update set attempts=case when crm_account_email_limits.window_started_at<now()-interval '15 minutes' then 1 else crm_account_email_limits.attempts+1 end,window_started_at=case when crm_account_email_limits.window_started_at<now()-interval '15 minutes' then now() else crm_account_email_limits.window_started_at end returning attempts`);
   if(result.rows[0].attempts>max)return false;
  }
  // Keep only bounded, hashed throttle history; never store passwords or codes.
  await tx.execute(sql`delete from crm_account_email_limits where key in (select key from crm_account_email_limits where window_started_at<now()-interval '1 day' limit 100)`);
  return true;
 });
}
export async function requestAccountEmail(input:Record<string,unknown>){
 const purpose=input.purpose;
 if(purpose!=='verify'&&purpose!=='reset')throw new AccessError('Choose a valid account email.',400);
 const keys=purpose==='verify'?['purpose','idToken','invite']:['purpose','email','invite'];
 if(Object.keys(input).some(key=>!keys.includes(key)))throw new AccessError('Invalid account email request.',400);
 const invite=input.invite;
 if(invite!==undefined&&(typeof invite!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(invite)))throw new AccessError('Invalid invitation link.',400);
 authConfiguration();emailConfiguration();accountLinkConfiguration();
 let email:string;
 if(purpose==='verify'){
  if(typeof input.idToken!=='string'||input.idToken.length>20000)throw new AccessError('Sign in again.',401);
  let identity;
  try{identity=await tenantAuth().verifyIdToken(input.idToken,true)}catch{throw new AccessError('Sign in again.',401)}
  if(!identity.email||Date.now()/1000-identity.auth_time>300)throw new AccessError('Sign in again.',401);
  if(identity.email_verified)return {status:'already_verified'};
  email=accountEmailAddress(identity.email);
 }else email=accountEmailAddress(input.email);
 const generic={status:'requested'};
 if(!await allowed(purpose,email)){
  if(purpose==='reset')return generic;
  throw new AccessError('Please check your inbox and wait 15 minutes before requesting more verification emails.',429);
 }
 try{
  const code=await accountActionCode(purpose,email);
  if(code===null)return generic;
  const action=new URL('/auth/action',publicOrigin());
  action.searchParams.set('mode',purpose==='verify'?'verifyEmail':'resetPassword');action.searchParams.set('oobCode',code);
  if(invite)action.searchParams.set('invite',String(invite));
  // A single native send attempt. Its acknowledgement is not inbox delivery.
  await sendAccountEmail(purpose,email,action.toString());
  return generic;
 }catch(error){
  // Reset responses must not reveal account existence or uncertain delivery.
  // Never log a provider exception: it may include recipient, bearer or code.
  const status=(error as {cause?:{upstreamStatus?:number}})?.cause?.upstreamStatus;
  console.warn('Account email could not be confirmed',{purpose,upstreamStatus:typeof status==='number'?status:null});
  if(purpose==='reset')return generic;
  throw new AccessError('Email delivery could not be confirmed. Check your inbox before requesting another email.',503);
 }
}
