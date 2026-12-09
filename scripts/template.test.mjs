import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const origin = 'https://folio.example.test';
const encoder = new TextEncoder();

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

test('auth enforces the request byte limit before using the database or hashing', async t => {
  const getDb = t.mock.fn();
  const passwordHash = t.mock.fn();
  const validPassword = t.mock.fn();
  stubModule(t, '../server/db.ts', { getDb });
  stubModule(t, '../server/auth.ts', { passwordHash, validPassword });
  const { POST } = require('../app/api/auth/route.ts');

  const json = JSON.stringify({ action: 'logout', label: 'é' });
  const exactText = json + ' '.repeat(4096 - encoder.encode(json).byteLength);
  const splitAt = json.indexOf('é') + 1;
  const oversized = encoder.encode(exactText + ' ');
  assert.equal(oversized.byteLength, 4097);
  assert.equal((exactText + ' ').length, 4096);

  const justOver = streamedRequest([oversized.subarray(0, splitAt), oversized.subarray(splitAt)]);
  assert.equal(justOver.request.headers.has('content-length'), false);
  assert.equal((await POST(justOver.request)).status, 413);

  const over = streamedRequest([oversized.subarray(0, splitAt), oversized.subarray(splitAt), encoder.encode(' ')]);
  assert.equal(over.request.headers.has('content-length'), false);
  assert.equal((await POST(over.request)).status, 413);
  assert.equal(over.pulls, 2);
  assert.equal(over.cancelled, true);
  assert.equal(getDb.mock.callCount(), 0);
  assert.equal(passwordHash.mock.callCount(), 0);
  assert.equal(validPassword.mock.callCount(), 0);

  for (const action of ['register', 'login']) {
    const credentials = encoder.encode(JSON.stringify({
      action,
      email: 'user@example.test',
      password: 'test-only-password',
      workspaceName: 'Test workspace',
    }));
    const padding = encoder.encode(' '.repeat(4097 - credentials.byteLength));
    const { request } = streamedRequest([credentials, padding]);
    assert.equal(request.headers.has('content-length'), false, action);
    assert.equal((await POST(request)).status, 413, action);
    assert.equal(getDb.mock.callCount(), 0, action);
    assert.equal(passwordHash.mock.callCount(), 0, action);
    assert.equal(validPassword.mock.callCount(), 0, action);
  }

  const exact = encoder.encode(exactText);
  const boundary = streamedRequest([exact.subarray(0, splitAt), exact.subarray(splitAt)]);
  const response = await POST(boundary.request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(boundary.cancelled, false);
  assert.equal(getDb.mock.callCount(), 1);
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
