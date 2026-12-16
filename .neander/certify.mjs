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

// The shared certification runner supplies an isolated disposable inbox.
// Native identity owns verification; Folio owns the branded email and session.
const run = randomUUID();
const workspaceName = 'Folio staging certification ' + run;
const email = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.ok(email && mailToken, 'Disposable certification inbox required');
const password = randomUUID() + 'aA1!';
const config = await (await request('/api/auth/config', 200)).json();
assert.ok(config.configured && !config.emulatorUrl, 'Actual native hosted authentication required');
async function native(operation, values) {
  const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + operation + '?key=' + encodeURIComponent(config.apiKey), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...values, tenantId: config.tenantId }), signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, 'Native account operation must succeed');
  return response.json();
}
const signup = await native('signUp', { email, password, returnSecureToken: true });
await request('/api/account-email', 200, 'POST', { purpose: 'verify', idToken: signup.idToken });
const mail = async path => {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), { headers: { Authorization: 'Bearer ' + mailToken }, signal: AbortSignal.timeout(20_000) });
  assert.equal(response.status, 200, 'Read the scoped disposable inbox'); return response.json();
};
let code;
const deadline = Date.now() + 300_000;
while (!code && Date.now() < deadline) {
  const list = await mail('/messages');
  for (const item of list['hydra:member'] || []) {
    if (item.subject !== 'Verify your email for Folio') continue;
    const message = await mail('/messages/' + encodeURIComponent(item.id));
    assert.ok(message.text && message.html?.length, 'Actual received HTML and plain-text alternatives');
    for (const raw of message.text.match(/https?:\/\/[^\s]+/g) || []) {
      const action = new URL(raw);
      if (action.origin === origin.origin && action.pathname === '/auth/action' && action.searchParams.get('mode') === 'verifyEmail') code = action.searchParams.get('oobCode');
    }
  }
  if (!code) await new Promise(resolve => setTimeout(resolve, 5000));
}
assert.ok(code, 'Receive Folio verification email at the configured app origin');
await native('update', { oobCode: code });
const signedIn = await native('signInWithPassword', { email, password, returnSecureToken: true });
const registration = await request('/api/auth', 200, 'POST', { action: 'session', idToken: signedIn.idToken });
cookie = registration.headers.getSetCookie()[0]?.split(';', 1)[0];
assert.ok(cookie?.startsWith('ledger_session='), 'Verified native identity must establish an app session');
const created = await (await request('/api/auth', 201, 'POST', { action: 'createWorkspace', name: workspaceName })).json();
workspaceId = created.workspace.id;

let reference;
try {
  const profile = await (await request('/api/auth', 200)).json();
  const workspace = profile.workspaces.find(item => item.name === workspaceName);
  assert.ok(workspace?.id && workspace.role === 'Admin', 'Find the isolated persisted workspace');
  workspaceId = workspace.id;

  const empty = await (await request('/api/crm', 200)).json();
  assert.equal(empty.companies.length, 0, 'Company onboarding starts empty');
  const company = await (await request('/api/crm', 201, 'POST', { type: 'company', name: 'Fictional certification company', domain: 'certification.example.test' })).json();
  assert.ok(company.id, 'Persist the first fictional company');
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
  const crm = async (status, method = 'GET', body, query = '') => (await request('/api/crm' + query, status, method, body)).json();
  for (const outcome of ['Booked', 'Taken over']) {
    const input = { type: 'intake', preparedBy: profile.user.id, requestId: randomUUID(), companyId: company.id, personName: 'Fictional prospect',
      name: 'Certification intake ' + outcome, assigneeId: profile.user.id, dueDate: new Date().toISOString().slice(0, 10) };
    const intake = await crm(201, 'POST', input);
    assert.deepEqual(await crm(200, 'POST', input), intake, 'Replay returns the same intake');
    const saved = await crm(200);
    const deal = saved.deals.find(item => item.id === intake.dealId);
    assert.equal(deal?.companyId, company.id, 'Persist deal at the selected company');
    assert.ok(saved.people.some(item => item.id === deal.personId && item.companyId === company.id), 'Persist the linked prospect');
    const queue = saved.tasks.filter(item => item.targetType === 'deal' && item.targetId === deal.id);
    assert.equal(queue.length, 1, 'Exactly one persisted intake reminder');
    assert.equal(queue[0].assigneeId, profile.user.id, 'Owner queue includes the reminder');
    assert.equal(queue[0].dueDate, input.dueDate);
    let manual = await crm(201, 'POST', { type: 'task', targetType: 'deal', targetId: deal.id, title: 'Fictional manual task' });
    if (outcome === 'Taken over') manual = await crm(200, 'PATCH', { type: 'task', id: manual.id, version: manual.version, done: true });
    const patch = { type: 'intake', id: deal.id, outcome, reason: 'Fictional staging handoff' };
    const handoff = await crm(200, 'PATCH', patch);
    assert.ok(handoff.cancelledAt, 'Cancel the pending intake reminder');
    assert.equal(handoff.outcome, outcome);
    assert.equal(handoff.reason, patch.reason);
    assert.deepEqual(await crm(200, 'GET', undefined, '?intake=' + deal.id), handoff);
    assert.deepEqual(await crm(200, 'PATCH', patch), handoff);
    assert.deepEqual(await crm(200, 'POST', input), handoff);
    const remaining = (await crm(200)).tasks.filter(item => item.targetType === 'deal' && item.targetId === deal.id);
    assert.deepEqual(remaining, [manual], 'Handoff and replay preserve the manual task and suppress the intake reminder');
    const other = await (await request('/api/auth', 201, 'POST', { action: 'createWorkspace', name: 'Fictional isolated workspace' })).json();
    workspaceId = other.workspace.id;
    await crm(404, 'GET', undefined, '?intake=' + deal.id);
    await crm(404, 'POST', input);
    await crm(404, 'PATCH', { type: 'task', id: intake.taskId, version: 1, assigneeId: profile.user.id });
    workspaceId = workspace.id;
  }
  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const person = await crm(201, 'POST', { type: 'person', name: 'Fictional browser prospect', companyId: company.id });
    const supportModule = '/clone-browser.mjs';
    const { checkHostedIntake } = await import(supportModule);
    await checkHostedIntake({ origin: origin.origin, cookie, workspaceId, company, person, user: profile.user.id, readCrm: () => crm(200) });
  }
  reference += '; lead intake replay and both handoff outcomes';
} finally {
  await request('/api/auth', 200, 'POST', { action: 'logout' });
}

await writeFile(process.argv[2], JSON.stringify({ database: { status: 'passed', reference }, auth: { status: 'passed', reference: 'native verified identity and Folio session' }, email: { status: 'passed', reference: 'received Folio verification HTML/plain and redeemed native code' } }));
