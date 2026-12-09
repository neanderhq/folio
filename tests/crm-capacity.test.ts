import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { GET, POST } from '../app/api/crm/route';
import { newSession, sessionCookie } from '../server/auth';
import { tenantAuth } from '../server/managed-identity';
import { fixtureToken } from '../scripts/support/auth-fixture';
import { withNativeFixtures } from '../scripts/support/runtime-fixtures';
import { getDb } from '../server/db';
import {
  companies, dealStageEvents, deals, memberships, notes, people, sessions, tasks, users, workspaces,
} from '../server/schema';
import { STAGES } from '../shared/crm';

const cases = [
  ['company', 'companies'],
  ['person', 'people'],
  ['deal', 'deals'],
  ['note', 'notes'],
  ['task', 'tasks'],
] as const;

async function checkCapacity([type, collection]: (typeof cases)[number]) {
  assert.ok(process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL, 'Use a disposable test database.');
  assert.equal(process.env.DATABASE_URL, process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL,
    'DATABASE_URL must match the disposable test database.');
  const db = getDb();
  const email = `capacity-${randomUUID()}@example.test`;
  const identity = await tenantAuth().verifyIdToken(await fixtureToken(email, randomUUID(), true));
  const fixtureLabels = Array.from({ length: 499 }, (_, index) => `Fixture ${index + 1}`);
  const { user, workspace, fields } = await db.transaction(async tx => {
    const [user] = await tx.insert(users).values({
      email, providerUid: identity.uid,
    }).returning({ id: users.id });
    const [workspace] = await tx.insert(workspaces).values({ name: 'Capacity test' }).returning({ id: workspaces.id });
    await tx.insert(memberships).values({ workspaceId: workspace.id, userId: user.id, role: 'Admin' });
    const workspaceId = workspace.id;
    const [company] = await tx.insert(companies).values(
      (type === 'company' ? fixtureLabels : ['Linked company']).map(name => ({ workspaceId, name })),
    ).returning({ id: companies.id });
    const [person] = await tx.insert(people).values(
      (type === 'person' ? fixtureLabels : ['Linked person']).map(name => ({
        workspaceId, name, companyId: company.id,
      })),
    ).returning({ id: people.id });
    const stage = STAGES.find(stage => stage !== 'Won' && stage !== 'Lost');
    assert.ok(stage);
    const dealFields = {
      companyId: company.id, personId: person.id, stage, owner: 'Test owner', valueCents: 100, currency: 'USD' as const,
    };
    const target = { targetType: 'company' as const, targetId: company.id };
    const fields = {
      company: (name: string) => ({ name }),
      person: (name: string) => ({ name, companyId: company.id }),
      deal: (name: string) => ({ name, ...dealFields }),
      note: (body: string) => ({ body, ...target }),
      task: (title: string) => ({ title, ...target }),
    };
    if (type === 'deal') {
      await tx.insert(deals).values(fixtureLabels.map(label => ({ workspaceId, ...fields.deal(label) })));
    }
    if (type === 'note') {
      await tx.insert(notes).values(fixtureLabels.map(label => ({ workspaceId, ...fields.note(label) })));
    }
    if (type === 'task') {
      await tx.insert(tasks).values(fixtureLabels.map(label => ({ workspaceId, ...fields.task(label) })));
    }
    return { user, workspace, fields: fields[type] };
  });
  try {
    const origin = process.env.FOLIO_APP_URL || 'http://localhost';
    const url = `${origin}/api/crm`;
    const cookie = sessionCookie(new Request(url), await newSession(user.id, identity.auth_time)).split(';')[0];
    const headers = { origin, cookie, 'x-workspace-id': workspace.id };
    const create = (label: string) => POST(new Request(url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ type, ...fields(label) }),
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
    const conflict = results.find(result => result.status === 409);
    assert.ok(conflict);
    assert.deepEqual(await conflict.json(), {
      error: `The workspace has reached its 500 ${type} record limit.`,
    });
    const read = await GET(new Request(url, { headers }));
    assert.equal(read.status, 200);
    const records = await read.json();
    assert.equal(records[collection].length, 500);
  } finally {
    await db.transaction(async tx => {
      await tx.delete(notes).where(eq(notes.workspaceId, workspace.id));
      await tx.delete(tasks).where(eq(tasks.workspaceId, workspace.id));
      await tx.delete(dealStageEvents).where(eq(dealStageEvents.workspaceId, workspace.id));
      await tx.delete(deals).where(eq(deals.workspaceId, workspace.id));
      await tx.delete(people).where(eq(people.workspaceId, workspace.id));
      await tx.delete(companies).where(eq(companies.workspaceId, workspace.id));
      await tx.delete(memberships).where(eq(memberships.workspaceId, workspace.id));
      await tx.delete(workspaces).where(eq(workspaces.id, workspace.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await tx.delete(users).where(eq(users.id, user.id));
    });
    await tenantAuth().deleteUser(identity.uid);
  }
}

void withNativeFixtures(async () => {
  for (const capacityCase of cases) {
    await test(`concurrent creates preserve the ${capacityCase[0]} collection limit and CRM read`, () => checkCapacity(capacityCase));
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
