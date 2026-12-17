import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const origin = 'https://folio.example.test';
const encoder = new TextEncoder();

test.before(() => {
  process.env.FOLIO_APP_URL = origin;
});


function streamedRequest(chunks, { path = '/api/auth', method = 'POST', contentLength } = {}) {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks[pulls++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const headers = new Headers({ origin, 'content-type': 'application/json' });
  if (contentLength !== undefined) headers.set('content-length', String(contentLength));
  const request = new Request(new URL(path, origin), {
    method,
    headers,
    body,
    duplex: 'half',
  });
  return { request, get pulls() { return pulls; }, get cancelled() { return cancelled; } };
}

function stubModule(t, path, stubs) {
  const original = require(path);
  const entry = require.cache[require.resolve(path)];
  entry.exports = { ...original, ...stubs };
  t.after(() => { entry.exports = original; });
}

test('territory rotation wraps, skips ineligible members, and advances only for an eligible owner', () => {
  const { nextRosterMember } = require('../shared/intake-territories.ts');
  const members = ['alex', 'robin', 'jo'];
  const eligible = new Set(['alex', 'jo']);
  assert.deepEqual(nextRosterMember(members, 0, eligible), { memberId: 'alex', nextIndex: 1 });
  assert.deepEqual(nextRosterMember(members, 1, eligible), { memberId: 'jo', nextIndex: 0 });
  assert.deepEqual(nextRosterMember(members, 2, new Set(['alex'])), { memberId: 'alex', nextIndex: 1 });
  assert.equal(nextRosterMember(members, 1, new Set()), null);
});

test('auth enforces the request byte limit before using the database or managed identity', async t => {
  const getDb = t.mock.fn();
  const verifiedIdentity = t.mock.fn();
  const signOut = t.mock.fn();
  stubModule(t, '../server/db.ts', { getDb });
  stubModule(t, '../server/auth.ts', { signOut });
  stubModule(t, '../server/managed-identity.ts', { verifiedIdentity });
  const { POST } = require('../app/api/auth/route.ts');

  const json = JSON.stringify({ action: 'logout', label: 'é' });
  const exactText = json + ' '.repeat(24_000 - encoder.encode(json).byteLength);
  const splitAt = json.indexOf('é') + 1;
  const oversized = encoder.encode(exactText + ' ');
  assert.equal(oversized.byteLength, 24_001);
  assert.equal((exactText + ' ').length, 24_000);

  const justOver = streamedRequest([oversized.subarray(0, splitAt), oversized.subarray(splitAt)]);
  assert.equal(justOver.request.headers.has('content-length'), false);
  assert.equal((await POST(justOver.request)).status, 413);

  const over = streamedRequest([oversized.subarray(0, splitAt), oversized.subarray(splitAt), encoder.encode(' ')]);
  assert.equal(over.request.headers.has('content-length'), false);
  assert.equal((await POST(over.request)).status, 413);
  assert.equal(over.pulls, 2);
  assert.equal(over.cancelled, true);
  assert.equal(getDb.mock.callCount(), 0);
  assert.equal(verifiedIdentity.mock.callCount(), 0);

  const session = encoder.encode(JSON.stringify({ action: 'session', idToken: 'fixture-token' }));
  const padding = encoder.encode(' '.repeat(24_001 - session.byteLength));
  const { request } = streamedRequest([session, padding]);
  assert.equal(request.headers.has('content-length'), false);
  assert.equal((await POST(request)).status, 413);
  assert.equal(getDb.mock.callCount(), 0);
  assert.equal(verifiedIdentity.mock.callCount(), 0);

  const exact = encoder.encode(exactText);
  const boundary = streamedRequest([exact.subarray(0, splitAt), exact.subarray(splitAt)]);
  const response = await POST(boundary.request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(boundary.cancelled, false);
  assert.equal(signOut.mock.callCount(), 1);
});

test('member and invitation writes require a current Admin after admission', async t => {
  const { invitations, memberships, users } = require('../server/schema.ts');
  const { PgDialect } = require('drizzle-orm/pg-core');
  const dialect = new PgDialect();
  const workspaceId = '00000000-0000-4000-8000-000000000001';
  const invitationId = '00000000-0000-4000-8000-000000000002';
  const initialInvitation = { id: invitationId, email: 'pending@example.test', role: 'Viewer', tokenHash: 'previous' };
  const roles = { actor: 'Admin', colleague: 'Member' };
  const rows = [];
  let demoteOnTransaction;
  const write = (table, values) => {
    if (table === memberships) {
      roles.colleague = values.role;
      return [];
    }
    assert.equal(table, invitations);
    Object.assign(rows.at(-1), values);
    return [rows.at(-1)];
  };
  const update = table => ({ set: values => ({ where: () => {
    const changed = write(table, values);
    return { returning: async () => changed };
  } }) });
  const tx = {
    execute: t.mock.fn(async query => dialect.sqlToQuery(query)),
    select: fields => ({ from: table => {
      if (table === memberships) return { where: condition => ({ for: async lock => {
        assert.equal(lock, 'share');
        assert.deepEqual(dialect.sqlToQuery(condition).params, [workspaceId, 'actor']);
        return [{ role: roles.actor }];
      } }) };
      if (table === users) return { innerJoin: () => ({ where: () => ({ limit: async () =>
        fields.role ? [{ id: 'colleague', role: roles.colleague }] : [],
      }) }) };
      assert.equal(table, invitations);
      return { where: () => ({ for: async () => [rows[0]], limit: async () => [] }) };
    } }),
    update,
    insert: table => ({ values: values => ({ returning: async () => {
      assert.equal(table, invitations);
      rows.push({ id: 'new-invitation', ...values });
      return [rows.at(-1)];
    } }) }),
  };
  const workspaceAccess = t.mock.fn(async () => ({ workspaceId, role: roles.actor, user: { id: 'actor' } }));
  const transaction = t.mock.fn(async operation => {
    if (demoteOnTransaction) roles.actor = 'Member';
    return operation(tx);
  });
  const sendInvitation = t.mock.fn(async () => 'fixture-message');
  stubModule(t, '../server/auth.ts', { workspaceAccess });
  stubModule(t, '../server/db.ts', { getDb: () => ({ transaction, update }) });
  stubModule(t, '../server/invitation-email.ts', { emailConfiguration: () => {}, publicOrigin: () => origin, sendInvitation });
  const authPath = require.resolve('../app/api/auth/route.ts');
  delete require.cache[authPath];
  const auth = require(authPath);
  const invitationPath = require.resolve('../app/api/invitations/route.ts');
  const invitation = require(invitationPath);
  t.after(() => {
    delete require.cache[authPath];
    delete require.cache[invitationPath];
  });

  for (const [route, body, status, check] of [
    [auth, { action: 'setMember', email: 'colleague@example.test', role: 'Viewer' }, 200, () => assert.equal(roles.colleague, 'Viewer')],
    [invitation, { action: 'revoke', id: invitationId }, 200, () => assert.ok(rows[0].revokedAt instanceof Date)],
    [invitation, { action: 'resend', id: invitationId }, 201, () => assert.notEqual(rows[0].tokenHash, initialInvitation.tokenHash)],
    [invitation, { action: 'invite', email: 'new@example.test', role: 'Member' }, 201, () => assert.equal(rows[1].email, 'new@example.test')],
  ]) {
    roles.actor = 'Admin';
    roles.colleague = 'Member';
    rows.splice(0, rows.length, { ...initialInvitation });
    const path = route === auth ? '/api/auth' : '/api/invitations';
    const post = () => route.POST(streamedRequest([encoder.encode(JSON.stringify(body))], { path }).request);
    const sends = sendInvitation.mock.callCount();
    const transactions = transaction.mock.callCount();
    demoteOnTransaction = true;
    assert.equal((await post()).status, 403, body.action);
    assert.equal((await workspaceAccess.mock.calls.at(-1).result).role, 'Admin');
    assert.equal(transaction.mock.callCount(), transactions + 1);
    if (body.action === 'setMember') {
      const lock = await tx.execute.mock.calls.at(-1).result;
      assert.equal(lock.sql, 'select id from crm_workspaces where id=$1 for no key update');
      assert.deepEqual(lock.params, [workspaceId]);
    }
    assert.deepEqual(roles, { actor: 'Member', colleague: 'Member' });
    assert.deepEqual(rows, [initialInvitation]);
    assert.equal(sendInvitation.mock.callCount(), sends);

    demoteOnTransaction = false;
    roles.actor = 'Admin';
    assert.equal((await post()).status, status, body.action);
    check();
    assert.equal(sendInvitation.mock.callCount(), sends + (status === 201 ? 1 : 0));
  }
});

test('request body reader preserves a UTF-8 character split across chunks with an empty chunk between them', async () => {
  const { readBodyText } = require('../server/request-body.ts');
  const bytes = encoder.encode('é');
  const { request } = streamedRequest([bytes.subarray(0, 1), new Uint8Array(0), bytes.subarray(1)]);
  const text = await readBodyText(request, bytes.byteLength, () => new Error('Body exceeded its byte limit'));
  assert.equal(text, 'é');
});

test('request body reader cancels an oversized declared length before pulling', async () => {
  const { readBodyText } = require('../server/request-body.ts');
  const stream = streamedRequest([encoder.encode('{}')], { contentLength: 3 });
  const tooLarge = new Error('Body exceeded its byte limit');

  await assert.rejects(readBodyText(stream.request, 2, () => tooLarge), error => error === tooLarge);
  assert.equal(stream.pulls, 0);
  assert.equal(stream.cancelled, true);
});

test('request body reader cancels when streamed bytes exceed the limit despite an in-range declared length', async () => {
  const { readBodyText } = require('../server/request-body.ts');
  const stream = streamedRequest([encoder.encode('{}'), encoder.encode(' '), encoder.encode(' ')], { contentLength: 2 });
  const tooLarge = new Error('Body exceeded its byte limit');

  assert.equal(stream.request.headers.get('content-length'), '2');
  await assert.rejects(readBodyText(stream.request, 2, () => tooLarge), error => error === tooLarge);
  assert.equal(stream.pulls, 2);
  assert.equal(stream.cancelled, true);
});

test('productivity rejects oversized and malformed bodies before updating notifications', async t => {
  const update = t.mock.fn();
  const getDb = t.mock.fn(() => ({ update }));
  const workspaceAccess = t.mock.fn(async () => ({ workspaceId: 'workspace', user: { id: 'user' } }));
  stubModule(t, '../server/db.ts', { getDb });
  stubModule(t, '../server/auth.ts', { workspaceAccess });
  const { PATCH } = require('../app/api/productivity/route.ts');
  const options = { path: '/api/productivity', method: 'PATCH' };

  const oversized = streamedRequest([encoder.encode('{"id":1}'), encoder.encode(' '.repeat(1024))], options);
  assert.equal(oversized.request.headers.has('content-length'), false);
  assert.equal((await PATCH(oversized.request)).status, 413);

  const malformed = streamedRequest([encoder.encode('{"id":1')], options);
  const response = await PATCH(malformed.request);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Provide a valid request.' });
  assert.equal(getDb.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
});

test('custom field saves retain the decoded limit for multilingual form values', async t => {
  const saveCustomValues = t.mock.fn(async () => true);
  const tx = {
    execute: async () => {},
    select: () => ({ from: () => ({ where: () => ({ for: () => ({
      limit: async () => [{ version: 1 }],
    }) }) }) }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [{ version: 2 }] }) }) }),
  };
  const getDb = t.mock.fn(() => ({ transaction: operation => operation(tx) }));
  stubModule(t, '../server/db.ts', { getDb });
  stubModule(t, '../server/auth.ts', { workspaceAccess: async () => ({ workspaceId: 'workspace' }) });
  stubModule(t, '../server/custom-fields.ts', { saveCustomValues });
  const { PUT } = require('../app/api/custom-fields/route.ts');
  const values = Object.fromEntries(Array.from({ length: 12 }, (_, index) => ['field-' + index, '界'.repeat(500)]));
  const form = JSON.stringify({ objectType: 'company', recordId: 1, version: 1, values });
  assert.ok(form.length < 16_384 && encoder.encode(form).length > 16_384);
  const put = text => PUT(streamedRequest([encoder.encode(text)], { path: '/api/custom-fields', method: 'PUT' }).request);

  const saved = await put(form);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { version: 2 });
  assert.deepEqual(saveCustomValues.mock.calls[0].arguments[4], values);

  const tooManyCharacters = await put(form + ' '.repeat(16_385 - form.length));
  assert.equal(tooManyCharacters.status, 413);
  const tooManyBytes = await put('界'.repeat(16_386));
  assert.equal(tooManyBytes.status, 413);
  assert.equal(getDb.mock.callCount(), 1);
  assert.equal(saveCustomValues.mock.callCount(), 1);
});
