// Verify the exact Folio revision through its public staging origin.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
assert.equal(origin.protocol, 'https:');
assert.equal(origin.href, origin.origin + '/');

let cookie;
let workspaceId;
async function request(path, expected, method = 'GET', body) {
  const headers = { Origin: origin.origin };
  if (cookie) headers.Cookie = cookie;
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin), {
    method, headers, body: JSON.stringify(body), redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  return response;
}

const ready = await request('/ready', 200);
assert.equal(await ready.text(), '', 'Readiness must have an empty body');
assert.equal(ready.headers.has('set-cookie'), false, 'Readiness must not create a session');
await request('/api/health', 200);
await request('/api/auth', 401);

// Each attempt owns its own fictional workspace. Folio has no account or
// workspace deletion route, so only the test note and session are removed.
const run = randomUUID();
const workspaceName = 'Folio staging certification ' + run;
const registration = await request('/api/auth', 201, 'POST', {
  action: 'register',
  email: `folio-cert-${run}@example.test`,
  password: randomUUID(),
  workspaceName,
});
cookie = registration.headers.getSetCookie()[0]?.split(';', 1)[0];
assert.ok(cookie?.startsWith('ledger_session='), 'Registration must establish an app session');

let reference;
try {
  const profile = await (await request('/api/auth', 200)).json();
  const workspace = profile.workspaces.find(item => item.name === workspaceName);
  assert.ok(workspace?.id && workspace.role === 'Admin', 'Find the isolated persisted workspace');
  workspaceId = workspace.id;

  const sample = await (await request('/api/crm', 200)).json();
  const company = sample.companies.find(item => item.domain === 'northstar.example.test');
  assert.ok(company?.id, 'The staged template must seed the fictional company');
  const body = 'Folio staging certification note ' + run;
  const note = await (await request('/api/crm', 201, 'POST', {
    type: 'note', targetType: 'company', targetId: company.id, body,
  })).json();
  try {
    const saved = await (await request('/api/crm', 200)).json();
    assert.ok(saved.notes.some(item => item.id === note.id && item.body === body
      && item.targetType === 'company' && item.targetId === company.id),
    'Read back the persisted note on the seeded company');
    reference = `note:${note.id}`;
  } finally {
    await request('/api/crm', 200, 'DELETE', { type: 'note', id: note.id, version: note.version });
  }
} finally {
  await request('/api/auth', 200, 'POST', { action: 'logout' });
}

await writeFile(process.argv[2], JSON.stringify({ database: { status: 'passed', reference } }));
