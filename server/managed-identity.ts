import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { publicOrigin } from './runtime-origin';
import { AccessError } from './access-error';

export function authConfiguration(){
 publicOrigin();
 const config={projectId:process.env.NEANDER_AUTH_PROJECT_ID,tenantId:process.env.NEANDER_AUTH_TENANT_ID,apiKey:process.env.NEANDER_AUTH_API_KEY,authDomain:process.env.NEANDER_AUTH_DOMAIN};
 if(Object.values(config).some(value=>!value))throw new AccessError('Company sign-in is not configured. Neander must prepare managed authentication.',503);
 let emulatorUrl:string|undefined;
 if(process.env.FIREBASE_AUTH_EMULATOR_HOST){
  const emulator=new URL(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`),origin=new URL(process.env.FOLIO_APP_URL||'https://invalid');
  if(process.env.FOLIO_TEST_PROVIDERS!=='1'||!config.projectId!.startsWith('demo-')||!['127.0.0.1','localhost','host.docker.internal'].includes(emulator.hostname)||!['127.0.0.1','localhost'].includes(origin.hostname))throw new AccessError('Auth emulator is restricted to isolated loopback tests.',503);
  // Admin SDK uses its server address; a browser on the loopback app host
  // must use that host, not Docker's internal host alias.
  emulatorUrl=`http://${origin.hostname}:${emulator.port}`;
 }
 return {...config as {[K in keyof typeof config]:string},...(emulatorUrl?{emulatorUrl}:{}),providers:process.env.NEANDER_AUTH_PROVIDERS||'password'};
}
export function tenantAuth(){
 const config=authConfiguration(),name=`folio-${config.projectId}`;
 const app=getApps().find(a=>a.name===name)||initializeApp({projectId:config.projectId,...(config.emulatorUrl?{}:{credential:applicationDefault()})},name);
 return getAuth(app).tenantManager().authForTenant(config.tenantId);
}
export async function verifiedIdentity(idToken:unknown){
 if(typeof idToken!=='string'||idToken.length>20000)throw new AccessError('Sign in again.',400);
 try{
  const identity=await tenantAuth().verifyIdToken(idToken,true);
  if(!identity.email||!identity.email_verified)throw new AccessError('Verify your email before entering a company workspace.',403);
  if(Date.now()/1000-identity.auth_time>300)throw new AccessError('Sign in again to continue.',401);
  return identity;
 }catch(e){if(e instanceof AccessError)throw e;const code=(e as {code?:string}).code||'';if(['auth/argument-error','auth/invalid-id-token','auth/id-token-expired','auth/id-token-revoked','auth/user-disabled','auth/tenant-id-mismatch','auth/user-not-found'].includes(code))throw new AccessError('Sign in again.',401);console.error('Managed identity unavailable',{code});throw new AccessError('Company sign-in is unavailable. Try again shortly.',503)}
}
export async function checkIdentity(uid:string,authTime:number,email:string){
 try{const identity=await tenantAuth().getUser(uid);if(identity.disabled||!identity.emailVerified||identity.email?.toLowerCase()!==email||authTime*1000<Date.parse(identity.tokensValidAfterTime||'1970-01-01'))throw new AccessError('Sign in again.',401)}
 catch(e){if(e instanceof AccessError)throw e;const code=(e as {code?:string}).code||'';if(['auth/user-not-found','auth/user-disabled'].includes(code))throw new AccessError('Sign in again.',401);throw new AccessError('Company identity is temporarily unavailable. Try again.',503)}
}
