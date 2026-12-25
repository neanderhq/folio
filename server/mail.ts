import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { visibleToRole } from './record-visibility';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { Credentials } from 'google-auth-library';
import addresses from 'email-addresses';
import { AccessError, tokenFrom, workspaceAccess } from './auth';
import { getDb } from './db';
import { companies, mailConnections, mailMessages, mailStates, memberships, people } from './schema';
import { authorization, exchange, freshTokens, gmail, labels, mailConfig, MailProviderError, providerError, requireMailConfig, revoke, seal, unseal, type GmailMessage } from './mail-provider';
type Actor=Awaited<ReturnType<typeof workspaceAccess>>;
type Tx=Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];
type Connection=typeof mailConnections.$inferSelect;
export type CapturedMail={subject:string;body:string;participants:string[];sentAt:string|null;personIds:number[];companyIds:number[]};
type ParsedMail = Omit<CapturedMail,'sentAt'|'personIds'|'companyIds'> & {internalDate:number};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const owner=(a:Actor)=>and(eq(mailConnections.workspaceId,a.workspaceId),eq(mailConnections.userId,a.user.id));
const stateOwner=(a:Actor)=>and(eq(mailStates.workspaceId,a.workspaceId),eq(mailStates.userId,a.user.id));
async function writer(tx:Tx,a:Actor){const [m]=await tx.select().from(memberships).where(and(eq(memberships.workspaceId,a.workspaceId),eq(memberships.userId,a.user.id))).for('share');if(!m)throw new AccessError('Workspace not found.',404);if(m.role==='Viewer')throw new AccessError('Viewers cannot connect or sync email.',403);}
async function connection(tx:Tx,a:Actor){const [c]=await tx.select().from(mailConnections).where(owner(a)).for('update');if(!c)throw new AccessError('Connect a mailbox first.',409);return c;}
const settingsChanged = () => new AccessError('Capture settings changed. Reload the saved settings before retrying.',409);
// Sealed credentials use base64url and dots. A colon suffix keeps the lease on
// the same row as the credentials it protects and accepts existing sealed values.
const savedTokens = (value: string) => value.split(':')[0];
const leaseDurationMs = 5 * 60_000;

async function withMailLease<T>(
  a: Actor,
  action: 'sync' | 'labels',
  version: unknown,
  run: (c: Connection, check: () => Promise<void>, commit: (write: (tx: Tx) => Promise<T>) => Promise<T>) => Promise<T>,
) {
  const db = getDb();
  const { c, lease, expiresAt } = await db.transaction(async tx => {
    await writer(tx,a);
    const c = await connection(tx,a);
    if(action === 'labels' && version !== c.version) throw settingsChanged();
    if(action === 'sync' && (!c.enabled || !c.labelId)) {
      throw new AccessError('Select a label and explicitly enable capture first.',409);
    }
    const [tokens, , previousExpiry] = c.tokens.split(':');
    const now = Date.now();
    if(Number(previousExpiry) > now) throw new AccessError('Email capture is already in progress. Retry shortly.',409);
    const expiresAt = now + leaseDurationMs;
    const lease = `${tokens}:${randomUUID()}:${expiresAt}`;
    await tx.update(mailConnections).set({tokens:lease}).where(eq(mailConnections.id,c.id));
    return {c:{...c,tokens},lease,expiresAt};
  });
  const validate = async (tx: Tx) => {
    await writer(tx,a);
    const current = await connection(tx,a);
    if(current.id !== c.id || current.version !== c.version) throw settingsChanged();
    if(current.tokens !== lease || Date.now() >= expiresAt) {
      throw new AccessError('Email capture is no longer current. Retry the request.',409);
    }
  };
  try {
    return await run(c, () => db.transaction(validate), write => db.transaction(async tx => {
      await validate(tx);
      return write(tx);
    }));
  } catch (error) {
    // A failed operation can release only its own claim. Expiry also permits recovery after interruption.
    await db.update(mailConnections).set({tokens:c.tokens})
      .where(and(eq(mailConnections.id,c.id),eq(mailConnections.tokens,lease))).catch(() => {});
    throw error;
  }
}
export async function startMail(request:Request,a:Actor){const c=requireMailConfig(),state=randomBytes(32).toString('base64url'),auth=await authorization(c,state);await getDb().transaction(async tx=>{await writer(tx,a);await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${a.workspaceId+':'+a.user.id}), 55119)`);await tx.delete(mailStates).where(stateOwner(a));await tx.insert(mailStates).values({hash:hash(state),workspaceId:a.workspaceId,userId:a.user.id,sessionHash:hash(tokenFrom(request)),verifier:seal(auth.verifier,c),expiresAt:new Date(Date.now()+600000)});});return auth.url;}
export async function finishMail(request:Request){const c=requireMailConfig(),u=new URL(request.url),state=u.searchParams.get('state')||'';if(!/^[\w-]{43}$/.test(state))throw new AccessError('Invalid or expired email authorization. Start again.',400);
 const db=getDb(),[s]=await db.update(mailStates).set({claimed:true}).where(and(eq(mailStates.hash,hash(state)),eq(mailStates.claimed,false),gt(mailStates.expiresAt,new Date()),eq(mailStates.sessionHash,hash(tokenFrom(request))))).returning();if(!s)throw new AccessError('Invalid, expired or already used email authorization. Start again.',400);
 try{
 const headers=new Headers(request.headers);headers.set('x-workspace-id',s.workspaceId);const a=await workspaceAccess(new Request(request.url,{headers}),true);if(a.user.id!==s.userId)throw new AccessError('Authorization belongs to another account.',403);
 if(u.searchParams.has('error'))return {workspace:s.workspaceId,outcome:'denied'};
 const code=u.searchParams.get('code');if(!code||code.length>4096)throw new AccessError('Missing authorization code. Start again.',400);
 const tokens=await exchange(c,code,unseal<string>(s.verifier,c));if(!tokens.access_token||!tokens.refresh_token)throw new AccessError('Google did not grant offline access. Reconnect and approve the requested access.',400);
 const profile=await gmail<{emailAddress:string}>(c,tokens,'/profile');if(typeof profile.emailAddress!=='string'||profile.emailAddress.length>254)throw new MailProviderError(503);const mailbox=profile.emailAddress.toLowerCase(),catalog=await labels(c,tokens);
 await db.transaction(async tx=>{await writer(tx,a);await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${a.workspaceId+':'+a.user.id}), 55119)`);const [pending]=await tx.select().from(mailStates).where(and(eq(mailStates.hash,s.hash),eq(mailStates.claimed,true),gt(mailStates.expiresAt,new Date()))).for('update');if(!pending)throw new AccessError('Authorization was cancelled. Start again.',409);
 const [existing]=await tx.select().from(mailConnections).where(owner(a)).for('update');if(existing&&existing.mailbox!==mailbox)throw new AccessError('A different mailbox is connected. Disconnect it explicitly before choosing another.',409);
 if(existing)await tx.update(mailConnections).set({tokens:seal(tokens,c),labels:catalog,status:existing.enabled?'ready':'disabled',error:null,version:existing.version+1}).where(eq(mailConnections.id,existing.id));else await tx.insert(mailConnections).values({workspaceId:a.workspaceId,userId:a.user.id,mailbox,tokens:seal(tokens,c),labels:catalog});
 });return {workspace:s.workspaceId,outcome:'connected'};
 }finally{await db.delete(mailStates).where(eq(mailStates.hash,s.hash));}
}
export async function disconnectMail(a:Actor){const config=mailConfig();const token=await getDb().transaction(async tx=>{await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${a.workspaceId+':'+a.user.id}), 55119)`);await tx.delete(mailStates).where(stateOwner(a));const [c]=await tx.delete(mailConnections).where(owner(a)).returning({tokens:mailConnections.tokens});return c?.tokens;});let revoked=false;if(token&&config){try{revoked=await revoke(config,unseal<Credentials>(savedTokens(token),config));}catch{ /* Local deletion is already final. */ }}return {deleted:true,remoteRevoked:revoked,message:revoked?'Local capture and Google grant were deleted.':'Local capture was deleted. Remove Neander CRM’s grant in your Google account settings if it remains there.'};}
function parseMessage(message:GmailMessage,c:Connection):ParsedMail|null {
 if(!message.labelIds?.includes(c.labelId!)||message.labelIds.some(l=>l==='SPAM'||l==='TRASH'))return null;
 const headers=message.payload?.headers||[];const participants=new Set<string>();for(const h of headers.filter(h=>['from','to','cc','bcc'].includes(h.name.toLowerCase()))){const parsed=addresses.parseAddressList(h.value);if(!parsed)return null;for(const item of parsed)for(const m of item.type==='group'?item.addresses:[item])participants.add(m.address.toLowerCase());}
 const chunks:string[]=[];let size=0;let unsupported=false;const visit=(part:GmailMessage['payload'],depth=0)=>{if(!part||depth>10)return;if(part.mimeType==='text/plain'&&!part.filename&&part.body?.data){if(part.body.data.length>90000){size=100000;return;}const contentType=part.headers?.find(h=>h.name.toLowerCase()==='content-type')?.value||'';const charset=/charset=["']?([^;\s"']+)/i.exec(contentType)?.[1];if(charset&&!['utf-8','us-ascii'].includes(charset.toLowerCase())){unsupported=true;return;}try{const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(part.body.data,'base64url'));size+=Buffer.byteLength(text);chunks.push(text);}catch{unsupported=true;}}for(const child of part.parts||[])visit(child,depth+1);};visit(message.payload);if(unsupported||!chunks.length||size>65536||participants.size>100)return null;
 return {subject:(headers.find(h=>h.name.toLowerCase()==='subject')?.value||'(No subject)').slice(0,1000),body:chunks.join('\n'),participants:[...participants],internalDate:Number(message.internalDate)};
}
function linkMessage(
  {internalDate,...message}: ParsedMail,
  c: Connection,
  records: {id:number;email:string|null;companyId:number}[],
): CapturedMail | null {
  const matched: typeof records = [];
  for(const email of message.participants) {
    if(email === c.mailbox) continue;
    const found = records.filter(p => p.email?.toLowerCase() === email);
    if(found.length > 1) return null;
    if(found.length === 1) matched.push(found[0]);
  }
  if(!matched.length) return null;
  return {
    ...message,
    sentAt:Number.isFinite(internalDate)&&internalDate>0?new Date(internalDate).toISOString():null,
    personIds:[...new Set(matched.map(p=>p.id))],
    companyIds:[...new Set(matched.map(p=>p.companyId))],
  };
}
export async function changeMail(a:Actor,b:Record<string,unknown>){
 const config=requireMailConfig();
 if(b.action==='labels'){
   return withMailLease<{message:string}>(a,'labels',b.version,async (c,check,commit) => {
     const tokens=await freshTokens(config,unseal<Credentials>(c.tokens,config));
     await check();
     const catalog=await labels(config,tokens);
     return commit(async tx => {
       await tx.update(mailConnections).set({labels:catalog,tokens:seal(tokens,config),version:c.version+1}).where(eq(mailConnections.id,c.id));
       return {message:'Labels refreshed.'};
     });
   });
 }
 return getDb().transaction(async tx=>{await writer(tx,a);const c=await connection(tx,a);if(b.version!==c.version)throw settingsChanged();
 if(b.action==='restart'){const version=c.version+1;await tx.update(mailConnections).set({version,generation:null,cursor:null,scanned:0,imported:0,skipped:0,status:c.enabled?'ready':'disabled',error:null}).where(eq(mailConnections.id,c.id));return {version,message:'Progress reset. Sync the selected label again; existing copies remain until reconciliation completes.'};}
 if(b.action!=='settings'||typeof b.labelId!=='string'||typeof b.enabled!=='boolean')throw new AccessError('Choose a label and explicit capture setting.',400);
 const selected=c.labels.find(l=>l.id===b.labelId);if(!selected)throw new AccessError('Choose an available personal label. Refresh labels if it was removed.',400);
 const changed=c.labelId!==selected.id;if(changed){await tx.delete(mailMessages).where(eq(mailMessages.connectionId,c.id));if(b.enabled)throw new AccessError('Save the new label with capture off first, then explicitly enable it.',400);}
 await tx.update(mailConnections).set({labelId:selected.id,labelName:selected.name,enabled:b.enabled,status:b.enabled?'ready':'disabled',error:null,version:c.version+1,...(changed||!b.enabled?{cursor:null,generation:null,scanned:0,imported:0,skipped:0,lastCompletedAt:changed?null:c.lastCompletedAt}:{})}).where(eq(mailConnections.id,c.id));return {message:changed?'Label saved and prior copies deleted. Enable capture explicitly when ready.':b.enabled?'Capture enabled. Use Sync now to import this label.':'Capture paused. Private copies are retained until you change label or disconnect.'};});}

type SyncResult = {ok:true;message:string} | {ok:false;error:string;status:number};

export async function syncMail(a:Actor): Promise<SyncResult> {
  const config = requireMailConfig();
  return withMailLease<SyncResult>(a,'sync',undefined,async (c,check,commit) => {
    const labelId = c.labelId!;
    const generation = c.generation || randomUUID();
    const scanned = c.generation ? c.scanned : 0;
    const imported = c.generation ? c.imported : 0;
    const skipped = c.generation ? c.skipped : 0;
    const messages: {providerId:string;payload:ParsedMail}[] = [];
    let saved = c.tokens;
    const saveError = async (tx: Tx, error: unknown): Promise<SyncResult> => {
      const safe = providerError(error);
      await tx.update(mailConnections).set({tokens:saved,status:safe instanceof MailProviderError&&safe.status===401?'revoked':'error',error:safe.message}).where(eq(mailConnections.id,c.id));
      return {ok:false,error:safe.message,status:safe instanceof AccessError?safe.status:safe.status===429?429:503};
    };
    let catalog: Connection['labels'];
    let count: number;
    let cursor: string | null;
    try {
      const tokens = await freshTokens(config,unseal<Credentials>(c.tokens,config));
      saved = seal(tokens,config);
      await check();
      catalog = await labels(config,tokens);
      if(!catalog.some(l=>l.id===labelId)) throw new MailProviderError(404);
      await check();
      const page = await gmail<{messages?:{id:string}[];nextPageToken?:string}>(config,tokens,'/messages',{labelIds:labelId,maxResults:'20',includeSpamTrash:'false',...(c.cursor?{pageToken:c.cursor}:{})});
      const items = page.messages || [];
      count = items.length;
      cursor = page.nextPageToken || null;
      if(count>20 || items.some(m=>typeof m.id!=='string'||!/^[\w-]{1,200}$/.test(m.id))) throw new MailProviderError(503);
      if(scanned+count>500) throw new AccessError('This sync exceeds 500 messages. Narrow the selected label, restart progress, then retry.',409);
      for(const item of items) {
        await check();
        let message: GmailMessage;
        try {
          message = await gmail<GmailMessage>(config,tokens,'/messages/'+encodeURIComponent(item.id),{format:'full'});
        } catch (e) {
          if(e instanceof MailProviderError && e.status===404) continue;
          throw e;
        }
        if(message.id!==item.id) throw new MailProviderError(503);
        const payload = parseMessage(message,c);
        if(payload) messages.push({providerId:message.id,payload});
      }
    } catch (e) {
      // Keep the last admitted page and cursor when a provider read fails.
      return commit(tx => saveError(tx,e));
    }
    return commit(async tx => {
      const records = await tx.select({id:people.id,email:people.email,companyId:people.companyId}).from(people).innerJoin(companies,and(eq(companies.id,people.companyId),eq(companies.workspaceId,a.workspaceId),isNull(companies.deletedAt))).where(and(eq(people.workspaceId,a.workspaceId),isNull(people.deletedAt)));
      let admitted: {providerId:string;payload:string}[];
      try {
        admitted = messages.flatMap(message => {
          const payload = linkMessage(message.payload,c,records);
          return payload ? [{providerId:message.providerId,payload:seal(payload,config)}] : [];
        });
      } catch (e) {
        return saveError(tx,e);
      }
      for(const message of admitted) {
        await tx.insert(mailMessages).values({connectionId:c.id,...message,seenGeneration:generation}).onConflictDoUpdate({
          target:[mailMessages.connectionId,mailMessages.providerId],
          set:{payload:message.payload,seenGeneration:generation},
        });
      }
      const complete = !cursor;
      if(complete) await tx.delete(mailMessages).where(and(eq(mailMessages.connectionId,c.id),ne(mailMessages.seenGeneration,generation)));
      await tx.update(mailConnections).set({tokens:saved,labels:catalog,cursor,generation:complete?null:generation,scanned:scanned+count,imported:imported+admitted.length,skipped:skipped+count-admitted.length,status:complete?'complete':'partial',error:null,...(complete?{lastCompletedAt:new Date()}: {})}).where(eq(mailConnections.id,c.id));
      return {ok:true,message:complete?'Selected label synchronized.':'Page saved. Continue sync to finish this label.'};
    });
  });
}
export async function readMail(a:Actor,record?:{type:string;id:number}){const db=getDb();if(record){const table=record.type==='person'?people:record.type==='company'?companies:null;if(!table)throw new AccessError('Mail links support people and companies.',400);const [r]=await db.select({id:table.id}).from(table).where(and(eq(table.id,record.id),eq(table.workspaceId,a.workspaceId),isNull(table.deletedAt),visibleToRole(table,a.role))).limit(1);if(!r)throw new AccessError('Record not found.',404);}
 const [c]=await db.select().from(mailConnections).where(owner(a));const config=mailConfig();if(!c)return {configured:!!config,controlled:config?.controlled||false,canWrite:a.role!=='Viewer',connection:null,messages:[]};
 const [activePeople,activeCompanies]=await Promise.all([db.select({id:people.id,name:people.name,email:people.email,companyId:people.companyId}).from(people).where(and(eq(people.workspaceId,a.workspaceId),isNull(people.deletedAt),visibleToRole(people,a.role))),db.select({id:companies.id,name:companies.name}).from(companies).where(and(eq(companies.workspaceId,a.workspaceId),isNull(companies.deletedAt),visibleToRole(companies,a.role)))]);
 let decryptionError:string|null=null;const visible=[];if(config){try{const rows=await db.select().from(mailMessages).where(eq(mailMessages.connectionId,c.id)).limit(500);for(const r of rows){const p=unseal<CapturedMail>(r.payload,config);const persons=activePeople.filter(x=>p.personIds.includes(x.id)&&activeCompanies.some(y=>y.id===x.companyId)&&x.email&&p.participants.includes(x.email.toLowerCase()));const companyIds=new Set(persons.map(p=>p.companyId));if(!persons.length||record&&!(record.type==='person'?persons.some(x=>x.id===record.id):companyIds.has(record.id)))continue;visible.push({id:r.id,...p,personIds:undefined,companyIds:undefined,people:persons.map(x=>({id:x.id,name:x.name})),companies:activeCompanies.filter(x=>companyIds.has(x.id))});}}catch(e){decryptionError=e instanceof AccessError?e.message:'Stored mail is unavailable.';}}
 visible.sort((a,b)=>(b.sentAt||'').localeCompare(a.sentAt||'')||a.id.localeCompare(b.id));return {configured:!!config,controlled:config?.controlled||false,canWrite:a.role!=='Viewer',connection:{mailbox:c.mailbox,labels:c.labels,labelId:c.labelId,enabled:c.enabled,version:c.version,status:c.status,error:decryptionError||c.error,scanned:c.scanned,imported:c.imported,skipped:c.skipped,lastCompletedAt:c.lastCompletedAt,hasMore:!!c.generation},messages:visible};
}
