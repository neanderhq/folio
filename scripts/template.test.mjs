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
