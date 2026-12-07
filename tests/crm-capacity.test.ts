import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { GET, POST } from '../app/api/crm/route';
import { newSession, passwordHash, sessionCookie } from '../server/auth';
import { getDb } from '../server/db';
import { companies, memberships, sessions, users, workspaces } from '../server/schema';

test('concurrent creates preserve the company collection limit and CRM read', async () => {
  assert.ok(process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL, 'Use a disposable test database.');
  assert.equal(process.env.DATABASE_URL, process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,
    'DATABASE_URL must match the disposable test database.');
  const db = getDb();
  const { user, workspace } = await db.transaction(async tx => {
    const [user] = await tx.insert(users).values({
      email: `capacity-${randomUUID()}@example.test`,
      passwordHash: passwordHash(randomUUID()),
    }).returning({ id: users.id });
    const [workspace] = await tx.insert(workspaces).values({ name: 'Capacity test' }).returning({ id: workspaces.id });
    await tx.insert(memberships).values({ workspaceId: workspace.id, userId: user.id, role: 'Admin' });
    await tx.insert(companies).values(Array.from({ length: 499 }, (_, index) => ({
      workspaceId: workspace.id, name: `Fixture company ${index + 1}`,
    })));
    return { user, workspace };
  });
  try {
    const origin = 'http://localhost';
    const url = `${origin}/api/crm`;
    const cookie = sessionCookie(new Request(url), await newSession(user.id)).split(';')[0];
    const headers = { origin, cookie, 'x-workspace-id': workspace.id };
    const create = (name: string) => POST(new Request(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'company', name }),
    }));
    let creates = Promise.allSettled<Response>([]);
    await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspace.id}), 73921)`);
      creates = Promise.allSettled([create('Cedar Studio'), create('Alder Studio')]);

      const deadline = performance.now() + 5_000;
      while (true) {
        const { rows: [row] } = await tx.execute<{ waiting: number }>(sql`
          select count(*)::int as waiting
          from pg_catalog.pg_locks
          where locktype = 'advisory'
            and database = (select oid from pg_catalog.pg_database where datname = current_database())
            and classid = hashtext(${workspace.id})::oid
            and objid = 73921::oid
            and objsubid = 2
            and not granted
        `);
        if (row.waiting === 2) break;
        assert.ok(performance.now() < deadline, 'Both creates must wait on the workspace lock before it is released.');
        await delay(20);
      }
    }).catch(async error => {
      await creates;
      throw error;
    });
    const results = (await creates).map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    const read = await GET(new Request(url, { headers }));
    assert.equal(read.status, 200);
    const records = await read.json();
    assert.equal(records.companies.length, 500);
  } finally {
    await db.transaction(async tx => {
      await tx.delete(companies).where(eq(companies.workspaceId, workspace.id));
      await tx.delete(memberships).where(eq(memberships.workspaceId, workspace.id));
      await tx.delete(workspaces).where(eq(workspaces.id, workspace.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await tx.delete(users).where(eq(users.id, user.id));
    });
  }
});
