import { NextResponse } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import { AccessError,currentUser,newSession,requireCurrentAdmin,sameOrigin,sessionCookie,signOut,workspaceAccess } from '../../../server/auth';
import { verifiedIdentity } from '../../../server/managed-identity';
import { getDb } from '../../../server/db';
import { seedNewWorkspace } from '../../../server/demo-seed';
import { memberships,users,workspaces } from '../../../server/schema';
import { readBodyText } from '../../../server/request-body';
export const dynamic='force-dynamic';
const json=(data:object,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'no-store'}});
function fail(e:unknown){if(e instanceof AccessError)return json({error:e.message},e.status);console.error('Auth request failed',{code:(e as {code?:string}).code});return json({error:'Request failed. Try again.'},503)}
async function form(request:Request){const text=await readBodyText(request,24_000,()=>new AccessError('Form too large.',413));try{const b=JSON.parse(text);if(b&&typeof b==='object'&&!Array.isArray(b))return b as Record<string,unknown>}catch{}throw new AccessError('Invalid form.',400)}
const emailOf=(v:unknown)=>{if(typeof v!=='string'||v.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))throw new AccessError('Enter a valid email.',400);return v.trim().toLowerCase()};
const nameOf=(v:unknown)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>120)throw new AccessError('Enter a workspace name.',400);return v.trim()};
export async function GET(request:Request){try{const user=await currentUser(request);const rows=await getDb().select({id:workspaces.id,name:workspaces.name,role:memberships.role}).from(memberships).innerJoin(workspaces,eq(workspaces.id,memberships.workspaceId)).where(eq(memberships.userId,user.id));return json({user,workspaces:rows})}catch(e){return fail(e)}}
export async function POST(request:Request){try{
 sameOrigin(request);const b=await form(request);
 if(b.action==='session'){
  const identity=await verifiedIdentity(b.idToken),email=emailOf(identity.email),db=getDb();
  const user=await db.transaction(async tx=>{
   await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${identity.uid}))`);
   await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${email}))`);
   const [native]=await tx.select().from(users).where(eq(users.providerUid,identity.uid)).limit(1);
   const [matchingEmail]=await tx.select().from(users).where(eq(users.email,email)).limit(1);
   if(native&&matchingEmail&&native.id!==matchingEmail.id)throw new AccessError('This verified email belongs to another Neander CRM profile. No profiles have been merged.',409);
   const existing=native||matchingEmail;
   if(existing?.providerUid&&existing.providerUid!==identity.uid)throw new AccessError('This account is linked to another identity. Contact your workspace admin.',409);
   if(existing){await tx.update(users).set({providerUid:identity.uid,passwordHash:null,email}).where(eq(users.id,existing.id));return existing}
   return (await tx.insert(users).values({email,providerUid:identity.uid}).returning())[0];
  });
  const token=await newSession(user.id,identity.auth_time),response=json({ok:true});response.headers.set('Set-Cookie',sessionCookie(request,token));return response;
 }
 if(b.action==='logout'){await signOut(request);const response=json({ok:true});response.headers.set('Set-Cookie',sessionCookie(request,'',true));return response}
 if(b.action==='createWorkspace'){
  const user=await currentUser(request),name=nameOf(b.name),db=getDb();if(b.examples!==undefined&&typeof b.examples!=='boolean')throw new AccessError('Choose whether to include fictional examples.',400);
  const workspace=await db.transaction(async tx=>{const [w]=await tx.insert(workspaces).values({name}).returning();await tx.insert(memberships).values({userId:user.id,workspaceId:w.id,role:'Admin'});if(b.examples===true)await seedNewWorkspace(tx,w.id,user.id);return w});return json({workspace},201);
 }
 if(b.action==='setMember'){
  const access=await workspaceAccess(request);if(access.role!=='Admin')throw new AccessError('Only admins can manage members.',403);const email=emailOf(b.email);if(!['Admin','Member','Viewer'].includes(String(b.role)))throw new AccessError('Choose a valid role.',400);
  await getDb().transaction(async tx=>{
   // Serialize role changes while allowing membership foreign-key checks.
   await tx.execute(sql`select id from crm_workspaces where id=${access.workspaceId} for no key update`);
   await requireCurrentAdmin(tx,access,'Only admins can manage members.');
   const [target]=await tx.select({id:users.id,role:memberships.role}).from(users).innerJoin(memberships,and(eq(users.id,memberships.userId),eq(memberships.workspaceId,access.workspaceId))).where(eq(users.email,email)).limit(1);
   if(!target)throw new AccessError('Invite this colleague before changing their role.',404);
   if(target.role==='Admin'&&b.role!=='Admin'){const admins=await tx.select().from(memberships).where(and(eq(memberships.workspaceId,access.workspaceId),eq(memberships.role,'Admin')));if(admins.length<=1)throw new AccessError('Keep at least one workspace admin.',409)}
   await tx.update(memberships).set({role:String(b.role)}).where(and(eq(memberships.workspaceId,access.workspaceId),eq(memberships.userId,target.id)));
  });return json({ok:true});
 }
 throw new AccessError('Invalid action.',400);
}catch(e){return fail(e)}}
