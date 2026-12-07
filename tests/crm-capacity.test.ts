import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq } from 'drizzle-orm';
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
    const results = await Promise.all([create('Cedar Studio'), create('Alder Studio')]);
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
