import { randomBytes,createHash } from 'node:crypto';
import { and,eq,sql,desc } from 'drizzle-orm';
import { getDb } from '../../../server/db';
import { AccessError,currentUser,requireCurrentAdmin,sameOrigin,workspaceAccess } from '../../../server/auth';
import { invitations,memberships,users,workspaces } from '../../../server/schema';
import { emailConfiguration,publicOrigin,sendInvitation } from '../../../server/invitation-email';
import { readBodyText } from '../../../server/request-body';
export const dynamic='force-dynamic';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const json=(data:object,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
function fail(e:unknown){if(e instanceof AccessError)return json({error:e.message},e.status);console.error('Invitation request failed',{code:(e as {code?:string}).code});return json({error:'Invitation request failed. Reload invitations before retrying.'},503)}
const summary=(row:typeof invitations.$inferSelect)=>({id:row.id,email:row.email,role:row.role,expiresAt:row.expiresAt,acceptedAt:row.acceptedAt,revokedAt:row.revokedAt,delivery:row.delivery});
export async function GET(request:Request){try{
 const token=new URL(request.url).searchParams.get('token');
 if(token){if(!/^[A-Za-z0-9_-]{43}$/.test(token))throw new AccessError('Invitation is unavailable.',404);const [row]=await getDb().select({invite:invitations,workspace:workspaces.name}).from(invitations).innerJoin(workspaces,eq(workspaces.id,invitations.workspaceId)).where(eq(invitations.tokenHash,hash(token))).limit(1);if(!row||row.invite.revokedAt||row.invite.expiresAt<new Date())throw new AccessError('This invitation expired or was revoked. Ask your admin for a new invitation.',410);return json({workspace:row.workspace,role:row.invite.role,accepted:!!row.invite.acceptedAt})}
 const access=await workspaceAccess(request);if(access.role!=='Admin')throw new AccessError('Only admins can manage invitations.',403);
 let emailConfigured=true;try{emailConfiguration();publicOrigin()}catch{emailConfigured=false}
 const rows=await getDb().select().from(invitations).where(eq(invitations.workspaceId,access.workspaceId)).orderBy(desc(invitations.createdAt)).limit(100);return json({emailConfigured,invitations:rows.map(summary)});
}catch(e){return fail(e)}}
export async function POST(request:Request){try{
 sameOrigin(request);const text=await readBodyText(request,4096,()=>new AccessError('Form too large.',413));let b:Record<string,unknown>;try{b=JSON.parse(text)}catch{throw new AccessError('Invalid form.',400)}if(!b||Array.isArray(b))throw new AccessError('Invalid form.',400);const db=getDb();
 if(b.action==='accept'){
  const user=await currentUser(request);if(typeof b.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.token))throw new AccessError('Invitation is unavailable.',404);
  const workspaceId=await db.transaction(async tx=>{
   const [row]=await tx.select().from(invitations).where(eq(invitations.tokenHash,hash(String(b.token)))).for('update');
   if(!row||row.revokedAt||row.expiresAt<new Date())throw new AccessError('This invitation expired or was revoked. Ask your admin for a new invitation.',410);
   if(row.email!==user.email)throw new AccessError('Sign in with the invited email address. No access has been granted.',403);
   if(row.acceptedBy){if(row.acceptedBy!==user.id)throw new AccessError('Invitation is unavailable.',409);return row.workspaceId}
   // An older invitation never changes an already-granted membership role.
   await tx.insert(memberships).values({userId:user.id,workspaceId:row.workspaceId,role:row.role}).onConflictDoNothing();
   await tx.update(invitations).set({acceptedBy:user.id,acceptedAt:new Date()}).where(eq(invitations.id,row.id));return row.workspaceId;
  });return json({ok:true,workspaceId});
 }
 const access=await workspaceAccess(request);if(access.role!=='Admin')throw new AccessError('Only admins can manage invitations.',403);
 if(b.action==='revoke'){
  const {id}=b;if(typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id))throw new AccessError('Choose an invitation.',400);
  await db.transaction(async tx=>{
   await requireCurrentAdmin(tx,access,'Only admins can manage invitations.');
   const rows=await tx.update(invitations).set({revokedAt:new Date()}).where(and(eq(invitations.id,id),eq(invitations.workspaceId,access.workspaceId),sql`${invitations.acceptedAt} is null`)).returning();if(!rows.length)throw new AccessError('Pending invitation not found.',404);
  });return json({ok:true});
 }
 if(b.action!=='invite'&&b.action!=='resend')throw new AccessError('Choose a valid invitation action.',400);
 emailConfiguration();const origin=publicOrigin(),token=randomBytes(32).toString('base64url');
 const row=await db.transaction(async tx=>{
  await tx.execute(sql`select id from crm_workspaces where id=${access.workspaceId} for update`);
  await requireCurrentAdmin(tx,access,'Only admins can manage invitations.');
  if(b.action==='resend'){
   if(typeof b.id!=='string'||!/^[0-9a-f-]{36}$/i.test(b.id))throw new AccessError('Choose an invitation.',400);
   const [prior]=await tx.select().from(invitations).where(and(eq(invitations.id,b.id),eq(invitations.workspaceId,access.workspaceId))).for('update');
   if(!prior||prior.acceptedAt||prior.revokedAt)throw new AccessError('Pending invitation not found.',404);
   return (await tx.update(invitations).set({tokenHash:hash(token),expiresAt:new Date(Date.now()+7*86400000),delivery:'pending',messageId:null,createdAt:new Date()}).where(eq(invitations.id,prior.id)).returning())[0];
  }
  if(typeof b.email!=='string'||b.email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email.trim()))throw new AccessError('Enter a valid email.',400);const email=b.email.trim().toLowerCase();
  if(!['Admin','Member','Viewer'].includes(String(b.role)))throw new AccessError('Choose a valid role.',400);
  const member=await tx.select({id:users.id}).from(users).innerJoin(memberships,eq(users.id,memberships.userId)).where(and(eq(users.email,email),eq(memberships.workspaceId,access.workspaceId))).limit(1);if(member.length)throw new AccessError('This colleague is already a member. Change their role in Members.',409);
  const pending=await tx.select().from(invitations).where(and(eq(invitations.workspaceId,access.workspaceId),eq(invitations.email,email),sql`${invitations.revokedAt} is null and ${invitations.acceptedAt} is null and ${invitations.expiresAt}>now()`)).limit(1);if(pending.length)throw new AccessError('An invitation is already pending. Resend or revoke it below.',409);
  return (await tx.insert(invitations).values({workspaceId:access.workspaceId,inviterId:access.user.id,email,role:String(b.role),tokenHash:hash(token),expiresAt:new Date(Date.now()+7*86400000)}).returning())[0];
 });
 const inviteUrl=`${origin}/?invite=${token}`;
 try{
  const messageId=await sendInvitation({email:row.email,role:row.role,workspace:access.workspaceName,url:inviteUrl});
  const updated=await db.update(invitations).set({delivery:'accepted',messageId}).where(and(eq(invitations.id,row.id),eq(invitations.tokenHash,hash(token)))).returning();
  if(!updated.length)throw new AccessError('Invitation changed while sending. Reload invitations for its current state.',409);
  return json({invitation:summary(updated[0]),inviteUrl,notice:'Email accepted by the provider. Delivery is not confirmed.'},201);
 }catch(e){
  if(e instanceof AccessError)throw e;
  // No automatic retry: the provider could have accepted the uncertain request.
  await db.update(invitations).set({delivery:'unknown'}).where(and(eq(invitations.id,row.id),eq(invitations.tokenHash,hash(token))));
  console.error('Invitation email outcome unconfirmed',{code:(e as {name?:string}).name});return json({error:'Email acceptance could not be confirmed. The invitation link is valid. Copy it or intentionally resend (which replaces this link).',id:row.id,inviteUrl,delivery:'unknown'},503);
 }
}catch(e){return fail(e)}}
