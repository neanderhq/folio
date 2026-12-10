import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout } from 'node:timers';
import { and, eq } from 'drizzle-orm';
import { GET as authGet } from '../app/api/auth/route';
import { DELETE, GET, POST } from '../app/api/mail/route';
import { newSession } from '../server/auth';
import { getDb } from '../server/db';
import { tenantAuth } from '../server/managed-identity';
import { fixtureToken } from '../scripts/support/auth-fixture';
import { withNativeFixtures } from '../scripts/support/runtime-fixtures';
import { requireMailConfig, seal } from '../server/mail-provider';
import { companies, mailConnections, mailMessages, memberships, people, sessions, users, workspaces } from '../server/schema';

function promptly<T>(result: Promise<T>): Promise<T> {
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Request did not finish while the provider was paused.')),2_000);
    void result.then(resolve,reject).finally(() => clearTimeout(timer));
  });
}

void withNativeFixtures(async () => {
  await test('mail operations release the database while waiting for the provider', async t => {
    assert(process.env.DATABASE_URL && process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,
      'Use an explicitly disposable, migrated test database.');
    const db = getDb();
    const origin = process.env.FOLIO_APP_URL!;
    const accessToken = randomUUID();
    let revocations = 0;
    const provider = createServer((request, response) => {
      const url = new URL(request.url!, 'http://localhost');
      if (request.method !== 'POST' || url.pathname !== '/revoke' || url.searchParams.get('token') !== accessToken) {
        response.writeHead(400).end();
        return;
      }
      revocations++;
      response.writeHead(200, {'content-type':'application/json'}).end('{}');
    });
    provider.listen(0,'127.0.0.1');
    await once(provider,'listening');
    t.after(() => new Promise<void>(resolve => provider.close(() => resolve())));
    const address = provider.address();
    assert.ok(address && typeof address !== 'string');
    const mailOrigin = 'http://127.0.0.1:'+address.port;
    const env = {
      FOLIO_GOOGLE_CLIENT_ID:'test-client',
      FOLIO_GOOGLE_CLIENT_SECRET:randomUUID(),
      FOLIO_GOOGLE_REDIRECT_URI:origin+'/api/mail/callback',
      FOLIO_MAIL_ENCRYPTION_KEY:randomBytes(32).toString('base64'),
      FOLIO_MAIL_CONTROLLED_PROVIDER:'1',
      FOLIO_MAIL_TEST_AUTH_ORIGIN:mailOrigin,
      FOLIO_MAIL_TEST_TRANSPORT_ORIGIN:mailOrigin,
    };
    for(const [key,value] of Object.entries(env)) {
      const previous = process.env[key];
      process.env[key] = value;
      t.after(() => {
        if(previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
    }

    const correspondent = 'contact@example.test';
    const email = `mail-${randomUUID()}@example.test`;
    const identity = await tenantAuth().verifyIdToken(await fixtureToken(email, randomUUID(), true));
    t.after(() => tenantAuth().deleteUser(identity.uid));
    const {userId,workspaceId} = await db.transaction(async tx => {
      const [user] = await tx.insert(users).values({email, providerUid:identity.uid}).returning();
      const [workspace] = await tx.insert(workspaces).values({name:'Mail lease test'}).returning();
      await tx.insert(memberships).values({userId:user.id,workspaceId:workspace.id,role:'Admin'});
      const [company] = await tx.insert(companies).values({workspaceId:workspace.id,name:'Test company'}).returning();
      await tx.insert(people).values({workspaceId:workspace.id,companyId:company.id,name:'Test contact',email:correspondent});
      return {userId:user.id,workspaceId:workspace.id};
    });
    const owner = and(eq(mailConnections.userId,userId),eq(mailConnections.workspaceId,workspaceId));
    t.after(async () => {
      await db.delete(mailConnections).where(owner);
      await db.delete(people).where(eq(people.workspaceId,workspaceId));
      await db.delete(companies).where(eq(companies.workspaceId,workspaceId));
      await db.delete(sessions).where(eq(sessions.userId,userId));
      await db.delete(memberships).where(eq(memberships.workspaceId,workspaceId));
      await db.delete(workspaces).where(eq(workspaces.id,workspaceId));
      await db.delete(users).where(eq(users.id,userId));
    });
    const cookie = 'ledger_session='+await newSession(userId, identity.auth_time);
    const request = (body?: object, method = body ? 'POST' : 'GET') => new Request(origin+'/api/mail',{
      method,headers:{origin,cookie,'x-workspace-id':workspaceId},body:body ? JSON.stringify(body) : undefined,
    });
    const label = {id:'Label_Fictional',name:'Fictional'};
    const [connection] = await db.insert(mailConnections).values({
      userId,workspaceId,mailbox:'mailbox@example.test',labelId:label.id,labels:[label],enabled:true,status:'ready',
      tokens:seal({access_token:accessToken,expiry_date:Date.now()+600_000},requireMailConfig()),
    }).returning();

    const messageId = 'message_1';
    const messagePath = '/messages/'+messageId;
    function providerResponse(input: URL) {
      assert.equal(input.origin,mailOrigin);
      if(input.pathname.endsWith('/labels')) return Response.json({labels:[{...label,type:'user'}]});
      if(input.pathname.endsWith('/messages')) return Response.json({messages:[{id:messageId}],nextPageToken:'next'});
      if(input.pathname.endsWith(messagePath)) return Response.json({
        id:messageId,labelIds:[label.id],internalDate:'1700000000000',
        payload:{mimeType:'text/plain',headers:[
          {name:'From',value:correspondent},
          {name:'To',value:connection.mailbox},
          {name:'Subject',value:'Test message'},
        ],body:{data:Buffer.from('Test body').toString('base64url')}},
      });
      assert.fail('Unexpected provider request');
    }

    const realFetch = globalThis.fetch;
    const requestUrl = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input);

    async function whileProviderPaused(action: object, path: string, expectedFullReads: number, verify: () => Promise<void>) {
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      let reads = 0;
      let fullReads = 0;
      const fetch = t.mock.method(globalThis,'fetch',async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = requestUrl(input);
        if (url.origin !== mailOrigin || url.pathname === '/revoke') return realFetch(input, init);
        if(url.pathname.endsWith(messagePath)) fullReads++;
        if(url.pathname.endsWith(path)) {
          reads++;
          entered.resolve();
          await resume.promise;
        }
        return providerResponse(url);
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
      assert.equal(fullReads,expectedFullReads);
    }

    async function setCapture(enabled: boolean, version: number) {
      const response = await promptly(POST(request({action:'settings',labelId:label.id,enabled,version})));
      assert.equal(response.status,200);
      return version+1;
    }

    async function assertPaused() {
      const paused = await GET(request()).then(response => response.json());
      assert.equal(paused.connection.status,'disabled');
      assert.equal(paused.connection.hasMore,false);
      assert.deepEqual(await db.select().from(mailMessages).where(eq(mailMessages.connectionId,connection.id)),[]);
    }

    const sync = {action:'sync'};
    let version = connection.version;
    await whileProviderPaused(sync,'/messages',0,async () => {
      const duplicates = Array.from({length:5},() => POST(request(sync)));
      const [ordinary,...responses] = await promptly(Promise.all([authGet(request()),...duplicates]));
      assert.equal(ordinary.status,200);
      assert(responses.every(response => response.status===409));
      version = await setCapture(false,version);
    });
    await assertPaused();

    version = await setCapture(true,version);
    await whileProviderPaused(sync,messagePath,1,async () => {
      version = await setCapture(false,version);
    });
    await assertPaused();

    version = await setCapture(true,version);
    async function assertStillLeased() {
      const response = await promptly(POST(request(sync)));
      assert.equal(response.status,409);
      assert.match((await response.json()).error,/already in progress/);
    }
    await whileProviderPaused(sync,'/messages',0,async () => {
      const restarted = await promptly(POST(request({action:'restart',version})));
      assert.equal(restarted.status,200);
      const { version: committed } = await restarted.json();
      assert.equal(committed,version+1);
      version=committed;
      await assertStillLeased();
    });
    await whileProviderPaused(sync,'/messages',0,async () => {
      version = await setCapture(true,version);
      await assertStillLeased();
    });
    assert.deepEqual(await db.select().from(mailMessages).where(eq(mailMessages.connectionId,connection.id)),[]);
    const fetch = t.mock.method(globalThis,'fetch',async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      return url.origin === mailOrigin ? providerResponse(url) : realFetch(input, init);
    });
    try {
      assert.equal((await POST(request(sync))).status,200);
    } finally {
      fetch.mock.restore();
    }
    const imported = await db.select({providerId:mailMessages.providerId}).from(mailMessages).where(eq(mailMessages.connectionId,connection.id));
    assert.deepEqual(imported,[{providerId:messageId}]);

    await whileProviderPaused({action:'labels',version},'/labels',0,async () => {
      delete process.env.FOLIO_MAIL_ENCRYPTION_KEY;
      try {
        const disconnected = await promptly(DELETE(request(undefined,'DELETE')));
        assert.equal(disconnected.status,200);
      } finally {
        process.env.FOLIO_MAIL_ENCRYPTION_KEY = env.FOLIO_MAIL_ENCRYPTION_KEY;
      }
    });
    assert.deepEqual(await db.select().from(mailConnections).where(owner),[]);
    assert.equal(revocations,0);

    await db.insert(mailConnections).values({
      userId,workspaceId,mailbox:connection.mailbox,labelId:label.id,labels:[label],enabled:true,status:'ready',version,
      tokens:seal({access_token:accessToken,expiry_date:Date.now()+600_000},requireMailConfig()),
    });
    await whileProviderPaused({action:'labels',version},'/labels',0,async () => {
      const disconnected = await promptly(DELETE(request(undefined,'DELETE')));
      assert.equal(disconnected.status,200);
      assert.equal((await disconnected.json()).remoteRevoked,true);
    });
    assert.equal(revocations,1);
    assert.deepEqual(await db.select().from(mailConnections).where(owner),[]);
  });
}).catch(error => { console.error(error); process.exitCode = 1; });
