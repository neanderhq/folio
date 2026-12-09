/** Compatibility setup for existing CRM regressions, using the official auth emulator
 * and real invitation APIs. This module is never imported by application code. */
import { GET,POST as authPost } from '../../app/api/auth/route';
import { POST as invitationPost } from '../../app/api/invitations/route';
import { tenantAuth } from '../../server/managed-identity';
export { GET };
const actors=new Map<string,string>();
export async function fixtureToken(email:string,password:string,register=false){
 const host=process.env.FIREBASE_AUTH_EMULATOR_HOST;if(!host||process.env.FOLIO_TEST_PROVIDERS!=='1')throw new Error('Official loopback Firebase Auth emulator is required.');
 const response=await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/accounts:${register?'signUp':'signInWithPassword'}?key=fictional`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true,tenantId:process.env.NEANDER_AUTH_TENANT_ID})}),body=await response.json();
 if(!response.ok)throw new Error(body.error?.message||'Emulator sign-in failed');
 if(register){await tenantAuth().updateUser(body.localId,{emailVerified:true});return fixtureToken(email,password)}return body.idToken as string;
}
export async function POST(request:Request){
 const b=await request.clone().json();if(b.action!=='register'&&b.action!=='login'&&b.action!=='setMember')return authPost(request);
 if(b.action==='setMember'){
  const changed=await authPost(request.clone());if(changed.status!==404)return changed;
  const response=await invitationPost(new Request(new URL('/api/invitations',request.url),{method:'POST',headers:request.headers,body:JSON.stringify({action:'invite',email:b.email,role:b.role})}));if(response.status!==201)return response;
  const invite=await response.json(),cookie=actors.get(String(b.email).toLowerCase());if(!cookie)throw new Error('Register fixture invitee first');
  const accepted=await invitationPost(new Request(new URL('/api/invitations',request.url),{method:'POST',headers:{origin:request.headers.get('origin')!,cookie,'content-type':'application/json'},body:JSON.stringify({action:'accept',token:new URL(invite.inviteUrl).searchParams.get('invite')})}));return accepted;
 }
 let idToken:string;try{idToken=await fixtureToken(b.email,b.password,b.action==='register')}catch{return Response.json({error:'Invalid fixture email or password.'},{status:401})}
 const session=await authPost(new Request(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({action:'session',idToken})}));if(!session.ok)return session;
 const cookie=session.headers.get('set-cookie')!.split(';')[0];actors.set(b.email.toLowerCase(),cookie);
 if(b.action==='register'){
  const workspace=await authPost(new Request(request.url,{method:'POST',headers:{...Object.fromEntries(request.headers),cookie},body:JSON.stringify({action:'createWorkspace',name:b.workspaceName,examples:b.examples===true})}));
  if(!workspace.ok)return workspace;return Response.json({ok:true},{status:201,headers:{'set-cookie':session.headers.get('set-cookie')!}});
 }
 return session;
}
