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

  const person = await (await request('/api/crm', 201, 'POST', {
    type: 'person', name: 'Fictional certification contact', companyId: company.id,
  })).json();
  const createDeal = async name => {
    const { id, version } = await (await request('/api/crm', 201, 'POST', {
      type: 'deal', name, companyId: company.id, personId: person.id,
      owner: 'Fictional owner', stage: 'Lead', valueCents: 0,
    })).json();
    return { id, version };
  };
  const first = await createDeal('Certification batch first');
  const second = await createDeal('Certification batch second');
  const stale = await createDeal('Certification batch stale');
  const invalid = await createDeal('Certification batch invalid');
  const unrelated = await createDeal('Certification unrelated');
  const taskTitle = 'Fictional certification follow-up';
  await request('/api/followups', 200, 'POST', {
    name: 'Certification Lost follow-up', stage: 'Lost', title: taskTitle,
    assigneeId: profile.user.id, offsetDays: 1, timeZone: 'UTC', enabled: true,
  });
  const getCrm = async () => (await request('/api/crm', 200)).json();
  const getHistory = async deal => (await (await request('/api/deals/history?dealId=' + deal.id, 200)).json()).events;
  const batch = async values => (await request('/api/crm?view=stage-batch', 200, 'PATCH', values)).json();
  const getReceipt = async () => (await (await request('/api/crm?view=latest-stage-batch', 200)).json()).receipt;
  const records = [
    { ...first, lostReason: 'Project cancelled' }, { ...second, lostReason: 'No budget' },
    { ...stale, lostReason: 'Timing' }, { ...invalid, lostReason: ' ' },
  ];
  const before = await getCrm();
  const beforeHistory = await Promise.all(records.map(getHistory));
  const preview = await batch({ mode: 'preview', stage: 'Lost', records });
  assert.deepEqual(preview.results.map(row => row.status), ['eligible', 'eligible', 'eligible', 'blocked']);
  assert.match(preview.results[3].message, /Lost reason/);
  assert.deepEqual(await getCrm(), before, 'Preview leaves deal versions, stages and tasks unchanged');
  assert.deepEqual(await Promise.all(records.map(getHistory)), beforeHistory, 'Preview leaves stage history unchanged');
  assert.equal(await getReceipt(), null, 'Preview creates no confirmation receipt');
  await request('/api/crm', 200, 'PATCH', { type: 'deal', ...stale, owner: 'Updated after preview' });

  const confirmation = {
    mode: 'confirm', stage: 'Lost', batchId: randomUUID(),
    records: records.map((row, i) => ({ ...row, approved: preview.results[i].status === 'eligible' })),
  };
  const receipt = await batch(confirmation);
  assert.deepEqual(receipt.results.map(row => row.status), ['moved', 'moved', 'blocked', 'blocked']);
  assert.match(receipt.results[2].message, /changed since/);
  assert.match(receipt.results[3].message, /Lost reason/);
  assert.deepEqual(await batch(confirmation), receipt, 'Retry returns the original outcomes');
  assert.deepEqual(await getReceipt(), receipt, 'An independent read returns the saved results');
  const after = await getCrm();
  for (const deal of [stale, invalid, unrelated]) assert.equal(after.deals.find(row => row.id === deal.id).stage, 'Lead');
  for (const [i, deal] of [first, second].entries()) {
    assert.equal(after.deals.find(row => row.id === deal.id).lostReason, records[i].lostReason);
    const history = await getHistory(deal);
    assert.equal(history.length, beforeHistory[i].length + 1);
    assert.equal(history.at(-1).toStage, 'Lost');
    assert.equal(after.tasks.filter(task => task.targetId === deal.id && task.title === taskTitle).length, 1);
  }
  assert.deepEqual(await Promise.all([stale, invalid].map(getHistory)), beforeHistory.slice(2));
  reference += `; stage batch:${receipt.batchId} (read-only preview, two moves, stale version, invalid Lost reason, saved outcomes, one event and follow-up per move)`;
} finally {
  await request('/api/auth', 200, 'POST', { action: 'logout' });
}

await writeFile(process.argv[2], JSON.stringify({ database: { status: 'passed', reference }, auth: { status: 'passed', reference: 'native verified identity and Folio session' }, email: { status: 'passed', reference: 'received Folio verification HTML/plain and redeemed native code' } }));
