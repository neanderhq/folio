import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { Pool } from 'pg';

test('registration and login share an expiring budget across email addresses', async t => {
  const databaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://127.0.0.1/folio_test';
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2030-01-01T00:00:00Z') });
  const unexpectedHash = () => { throw new Error('Unexpected password hash'); };
  const hash = t.mock.method(crypto, 'scrypt', unexpectedHash);
  const hashSync = t.mock.method(crypto, 'scryptSync', unexpectedHash);
  syncBuiltinESMExports();
  t.after(() => {
    if (databaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = databaseUrl;
    hash.mock.restore();
    hashSync.mock.restore();
    syncBuiltinESMExports();
  });

  const connect = t.mock.method(Pool.prototype, 'connect', () => { throw new Error('Unexpected transaction'); });
  const query = t.mock.method(Pool.prototype, 'query', async (statement: unknown) => {
    assert(statement && typeof statement === 'object' && 'text' in statement && typeof statement.text === 'string');
    assert.match(statement.text, /^select .* from "crm_users"/);
    // Registration fixtures already exist, and the login fixtures are unregistered.
    return { rows: statement.text.startsWith('select "id" from') ? [['fixture-user']] : [] };
  });

  const { POST } = await import('../app/api/auth/route');
  const origin = 'http://folio.example.test';
  const post = (action: 'register' | 'login', email: string) => POST(new Request(`${origin}/api/auth`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action, email, password: 'Fictional test password', workspaceName: 'Test workspace' }),
  }));

  for (let i = 0; i < 15; i++) {
    assert.equal((await post('register', `member-${i}@example.test`)).status, 409);
    assert.equal((await post('login', `guest-${i}@example.test`)).status, 401);
  }
  const admittedQueries = query.mock.callCount();
  assert.equal((await post('register', 'new-member@example.test')).status, 429);
  t.mock.timers.tick(59_999);
  assert.equal((await post('login', 'new-guest@example.test')).status, 429);
  assert.equal(hash.mock.callCount() + hashSync.mock.callCount(), 0);
  assert.equal(query.mock.callCount(), admittedQueries);
  assert.equal(connect.mock.callCount(), 0);

  t.mock.timers.tick(1);
  assert.equal((await post('login', 'new-guest@example.test')).status, 401);
  assert.equal((await post('register', 'new-member@example.test')).status, 409);
});
