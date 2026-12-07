import assert from 'node:assert/strict';
import test from 'node:test';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { Pool } from 'pg';
import { DELETE, PATCH, POST } from '../app/api/crm/route';
import { checkCrmWriteBudget } from '../server/crm-write-budget';
import { companies, memberships, sessions, tasks } from '../server/schema';

test('CRM write budgets are isolated by workspace and reset after expiry', () => {
  const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  for (let write = 0; write < 60; write++) checkCrmWriteBudget(first, 0);

  assert.throws(() => checkCrmWriteBudget(first.toUpperCase(), 1_000), { status: 429, retryAfter: 59 });
  assert.doesNotThrow(() => checkCrmWriteBudget(second, 1_000));
  assert.doesNotThrow(() => checkCrmWriteBudget(first, 60_000));
});

test('CRM write routes share a budget within each authorized workspace', async t => {
  const first = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const second = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const userId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const databaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://localhost/crm_test';
  t.after(() => {
    if (databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = databaseUrl;
  });

  const taskColumns = Object.keys(getTableColumns(tasks));
  let mutations = 0;
  let updatedTaskVersion = 1;
  async function query({ text }: { text: string }, params: unknown[] = []) {
    const [operation] = text.split(' ');
    const usesTable = (table: Parameters<typeof getTableName>[0]) =>
      text.includes(`"${getTableName(table)}"`);
    const workspaceId = params.find(value => value === first || value === second);

    if (usesTable(sessions)) return { rows: [[userId, 'member@example.test']] };
    if (usesTable(memberships)) {
      return { rows: workspaceId && params.includes(userId) ? [['Member', 'Test workspace']] : [] };
    }
    if (['insert', 'update', 'delete'].includes(operation)) mutations++;
    if (['begin', 'commit', 'rollback'].includes(text) || text.startsWith('select pg_advisory_xact_lock(')) {
      return { rows: [] };
    }
    assert.ok(workspaceId, 'Expected a workspace-scoped CRM query');
    if (usesTable(companies) && operation === 'select') return { rows: [[1]] };

    assert.ok(usesTable(tasks), 'Expected a task query');
    if (operation === 'select' && !text.includes('for update')) return { rows: [] };
    if (operation === 'update') updatedTaskVersion++;
    const task: Record<string, unknown> = {
      id: 1,
      workspaceId,
      targetType: 'company',
      targetId: 1,
      title: operation === 'update' ? 'Updated task' : 'Test task',
      dueDate: null,
      assigneeId: null,
      done: false,
      version: operation === 'update' || operation === 'select' ? updatedTaskVersion : 1,
      createdAt: '2026-01-01 00:00:00',
    };
    return { rows: [taskColumns.map(column => task[column] ?? null)] };
  }

  const client = { query, release() {} };
  t.mock.method(Pool.prototype, 'query', query);
  t.mock.method(Pool.prototype, 'connect', async () => client);

  const origin = 'http://crm.example.test';
  function request(method: string, workspaceId: string, body: object) {
    return new Request(`${origin}/api/crm`, {
      method,
      headers: {
        origin,
        cookie: `ledger_session=${'a'.repeat(43)}`,
        'content-type': 'application/json',
        'x-workspace-id': workspaceId,
      },
      body: JSON.stringify(body),
    });
  }
  const createTask = { type: 'task', targetType: 'company', targetId: 1, title: 'Test task' };
  const updateTask = { type: 'task', id: 59, version: 1, title: 'Updated task' };
  const deleteTask = { type: 'task', id: 60, version: 1 };

  for (let id = 1; id <= 58; id++) {
    const response = await DELETE(request('DELETE', first, { ...deleteTask, id }));
    assert.equal(response.status, 200, `DELETE ${id} within the budget`);
  }
  assert.equal((await PATCH(request('PATCH', first, updateTask))).status, 200);
  assert.equal((await POST(request('POST', first, createTask))).status, 201);
  assert.equal(mutations, 60);

  for (const [method, handler, body] of [
    ['POST', POST, createTask],
    ['PATCH', PATCH, { ...updateTask, version: 2, title: 'Another update' }],
    ['DELETE', DELETE, deleteTask],
  ] as const) {
    const response = await handler(request(method, first, body));
    assert.equal(response.status, 429, `${method} shares the exhausted budget`);
    assert.match(response.headers.get('retry-after') ?? '', /^(?:[1-9]|[1-5][0-9]|60)$/);
    assert.equal(mutations, 60, `${method} was rejected before mutation`);
  }

  const response = await POST(request('POST', second, createTask));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).workspaceId, second);
  assert.equal(mutations, 61);
});
