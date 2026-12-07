import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers';
import { and, eq } from 'drizzle-orm';
import { GET as authGet } from '../app/api/auth/route';
import { DELETE, GET, POST } from '../app/api/mail/route';
import { newSession } from '../server/auth';
import { getDb } from '../server/db';
import { requireMailConfig, seal } from '../server/mail-provider';
import { mailConnections, mailMessages, memberships, sessions, users, workspaces } from '../server/schema';

function promptly<T>(result: Promise<T>): Promise<T> {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Request did not finish while the provider was paused.')),2_000);
    void result.then(resolve,reject).finally(() => clearTimeout(timer));
  });
}

test('mail operations release the database while waiting for the provider', async t => {
  assert(process.env.DATABASE_URL && process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,
    'Use an explicitly disposable, migrated test database.');
  const db = getDb();
  const origin = 'http://127.0.0.1:4350';
  const env = {
    FOLIO_GOOGLE_CLIENT_ID:'test-client',
    FOLIO_GOOGLE_CLIENT_SECRET:randomUUID(),
    FOLIO_GOOGLE_REDIRECT_URI:origin+'/api/mail/callback',
    FOLIO_MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),
    FOLIO_MAIL_CONTROLLED_PROVIDER:'1',
    FOLIO_MAIL_TEST_AUTH_ORIGIN:origin,
    FOLIO_MAIL_TEST_TRANSPORT_ORIGIN:origin,
  };
  for(const [key,value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if(previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  const {userId,workspaceId} = await db.transaction(async tx => {
    const [user] = await tx.insert(users).values({email:`mail-${randomUUID()}@example.test`,passwordHash:'unused'}).returning();
    const [workspace] = await tx.insert(workspaces).values({name:'Mail lease test'}).returning();
    await tx.insert(memberships).values({userId:user.id,workspaceId:workspace.id,role:'Admin'});
    return {userId:user.id,workspaceId:workspace.id};
  });
  const owner = and(eq(mailConnections.userId,userId),eq(mailConnections.workspaceId,workspaceId));
  t.after(async () => {
    await db.delete(mailConnections).where(owner);
    await db.delete(sessions).where(eq(sessions.userId,userId));
    await db.delete(memberships).where(eq(memberships.workspaceId,workspaceId));
    await db.delete(workspaces).where(eq(workspaces.id,workspaceId));
    await db.delete(users).where(eq(users.id,userId));
  });
  const cookie = 'ledger_session='+await newSession(userId);
  const request = (body?: object, method = body ? 'POST' : 'GET') => new Request(origin+'/api/mail',{
    method,headers:{origin,cookie,'x-workspace-id':workspaceId},body:body ? JSON.stringify(body) : undefined,
  });
  const label = {id:'Label_Fictional',name:'Fictional'};
  const [connection] = await db.insert(mailConnections).values({
    userId,workspaceId,mailbox:'mailbox@example.test',labelId:label.id,labels:[label],enabled:true,status:'ready',
    tokens:seal({access_token:randomUUID(),expiry_date:Date.now()+600_000},requireMailConfig()),
  }).returning();

  async function whileProviderPaused(action: object, path: string, verify: () => Promise<void>) {
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let reads = 0;
    const fetch = t.mock.method(globalThis,'fetch',async (input: URL) => {
      assert.equal(input.origin,origin);
      if(input.pathname.endsWith(path)) {
        reads++;
        entered.resolve();
        await resume.promise;
      }
      if(input.pathname.endsWith('/labels')) return Response.json({labels:[{...label,type:'user'}]});
      if(input.pathname.endsWith('/messages')) return Response.json({messages:[],nextPageToken:'next'});
      assert.fail('Unexpected provider request');
    });
    const pending = POST(request(action));
    try {
      await promptly(entered.promise);
      await verify();
      assert.equal(reads,1);
    } finally {
      resume.resolve();
      await pending;
      fetch.mock.restore();
    }
    assert.equal((await pending).status,409);
  }

  const sync = {action:'sync'};
  await whileProviderPaused(sync,'/messages',async () => {
    const duplicates = Array.from({length:5},() => POST(request(sync)));
    const [ordinary,...responses] = await promptly(Promise.all([authGet(request()),...duplicates]));
    assert.equal(ordinary.status,200);
    assert(responses.every(response => response.status===409));
    const disabled = await promptly(POST(request({action:'settings',labelId:label.id,enabled:false,version:1})));
    assert.equal(disabled.status,200);
  });
  const paused = await GET(request()).then(response => response.json());
  assert.equal(paused.connection.status,'disabled');
  assert.equal(paused.connection.hasMore,false);
  assert.deepEqual(await db.select().from(mailMessages).where(eq(mailMessages.connectionId,connection.id)),[]);

  await whileProviderPaused({action:'labels',version:2},'/labels',async () => {
    delete process.env.FOLIO_MAIL_ENCRYPTION_KEY;
    try {
      const disconnected = await promptly(DELETE(request(undefined,'DELETE')));
      assert.equal(disconnected.status,200);
    } finally {
      process.env.FOLIO_MAIL_ENCRYPTION_KEY = env.FOLIO_MAIL_ENCRYPTION_KEY;
    }
  });
  assert.deepEqual(await db.select().from(mailConnections).where(owner),[]);
});
