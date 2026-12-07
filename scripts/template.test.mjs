import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const origin = 'https://folio.example.test';
const encoder = new TextEncoder();

function streamedRequest(chunks) {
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
  const request = new Request(new URL('/api/auth', origin), {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body,
    duplex: 'half',
  });
  return { request, get pulls() { return pulls; }, get cancelled() { return cancelled; } };
}

test('auth enforces the request byte limit before using the database or hashing', async t => {
  const getDb = t.mock.fn();
  const passwordHash = t.mock.fn();
  const validPassword = t.mock.fn();
  for (const [path, stubs] of [
    ['../server/db.ts', { getDb }],
    ['../server/auth.ts', { passwordHash, validPassword }],
  ]) {
    const original = require(path);
    const entry = require.cache[require.resolve(path)];
    entry.exports = { ...original, ...stubs };
    t.after(() => { entry.exports = original; });
  }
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

  const exact = encoder.encode(exactText);
  const boundary = streamedRequest([exact.subarray(0, splitAt), exact.subarray(splitAt)]);
  const response = await POST(boundary.request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(boundary.cancelled, false);
  assert.equal(getDb.mock.callCount(), 1);
});

test('request body reader preserves a UTF-8 character split across chunks', async () => {
  const { readBodyText } = require('../server/request-body.ts');
  const bytes = encoder.encode('é');
  const { request } = streamedRequest([bytes.subarray(0, 1), bytes.subarray(1)]);
  const text = await readBodyText(request, bytes.byteLength, () => new Error('Body exceeded its byte limit'));
  assert.equal(text, 'é');
});
