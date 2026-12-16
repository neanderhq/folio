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
  const multipart = body instanceof FormData;
  if (body && !multipart) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, origin), {
    method, headers, body: multipart ? body : JSON.stringify(body), redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, `${method} ${path}`);
  return response;
}

async function checkStageRoles(settings, transition, asMember) {
  const address = `folio-stage-${run}@${email.split('@')[1]}`;
  const credentials = { address, password: randomUUID() + 'aA1!' };
  const inbox = await mail('/accounts', 201, { method: 'POST', body: credentials });
  const { token } = await mail('/token', 200, { method: 'POST', body: credentials });
  const adminCookie = cookie;
  try {
    const invitation = await (await request('/api/invitations', 201, 'POST', { action: 'invite', email: address, role: 'Member' })).json();
    const invite = new URL(invitation.inviteUrl);
    assert.equal(invite.origin, origin.origin);
    const inviteToken = invite.searchParams.get('invite');
    assert.ok(inviteToken, 'Member invitation has an acceptance token');
    cookie = undefined;
    const memberCookie = await verifiedSession(address, token);
    cookie = memberCookie;
    await request('/api/crm', 404);
    await request('/api/invitations', 200, 'POST', { action: 'accept', token: inviteToken });
    const readRole = async () => (await (await request('/api/auth', 200)).json()).workspaces.find(item => item.id === workspaceId)?.role;
    assert.equal(await readRole(), 'Member');
    await request('/api/custom-fields', 403, 'PATCH', settings);
    const moved = await asMember();
    cookie = adminCookie;
    await request('/api/auth', 200, 'POST', { action: 'setMember', email: address, role: 'Viewer' });
    cookie = memberCookie;
    assert.equal(await readRole(), 'Viewer');
    await request('/api/crm', 200);
    await request('/api/custom-fields', 403, 'PATCH', settings);
    await request('/api/crm', 403, 'PATCH', { ...transition, version: moved.version, stage: 'Discovery' });
    await request('/api/auth', 200, 'POST', { action: 'logout' });
    return moved;
  } finally {
    cookie = adminCookie;
    await mail('/accounts/' + encodeURIComponent(inbox.id), 204, { token, method: 'DELETE' });
  }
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
async function mail(path, expected, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, expected, 'Disposable certification inbox operation');
  return expected === 204 ? undefined : response.json();
}

async function verifiedSession(address, token) {
  const password = randomUUID() + 'aA1!';
  const signup = await native('signUp', { email: address, password, returnSecureToken: true });
  await request('/api/account-email', 200, 'POST', { purpose: 'verify', idToken: signup.idToken });
  let code;
  const deadline = Date.now() + 300_000;
  while (!code && Date.now() < deadline) {
    const list = await mail('/messages', 200, { token });
    for (const item of list['hydra:member'] || []) {
      if (item.subject !== 'Verify your email for Folio') continue;
      const message = await mail('/messages/' + encodeURIComponent(item.id), 200, { token });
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
  const signedIn = await native('signInWithPassword', { email: address, password, returnSecureToken: true });
  const registration = await request('/api/auth', 200, 'POST', { action: 'session', idToken: signedIn.idToken });
  const sessionCookie = registration.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert.ok(sessionCookie?.startsWith('ledger_session='), 'Verified native identity must establish an app session');
  return sessionCookie;
}

cookie = await verifiedSession(email, mailToken);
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
  const stagePerson = await crm(201, 'POST', { type: 'person', name: 'Fictional stage contact', companyId: company.id });
  const qualification = await (await request('/api/custom-fields', 201, 'POST', {
    objectType: 'deal', kind: 'checkbox', name: 'Qualification confirmed', required: false, unique: false,
  })).json();
  const fieldKeys = ['valueCents', qualification.id];
  const settings = { action: 'stageRequirements', stage: 'Proposal', fieldKeys };
  await request('/api/custom-fields', 200, 'PATCH', settings);
  await request('/api/followups', 200, 'POST', {
    name: 'Proposal next step', stage: 'Proposal', title: 'Review proposal', assigneeId: profile.user.id,
    offsetDays: 2, timeZone: 'UTC', enabled: true,
  });
  const stageDeal = name => crm(201, 'POST', { type: 'deal', name, companyId: company.id, personId: stagePerson.id,
    stage: 'Lead', owner: 'Fictional owner', valueCents: 1000 });
  const gated = await stageDeal('Fictional proposal gate');
  const history = async () => (await (await request('/api/deals/history?dealId=' + gated.id, 200)).json()).events;
  const beforeEvents = await history();
  const transition = { type: 'deal', id: gated.id, version: gated.version, stage: 'Proposal', valueCents: 0 };
  const readDeal = async () => (await crm(200)).deals.find(deal => deal.id === gated.id);
  const readTasks = async () => (await crm(200)).tasks.filter(task => task.targetType === 'deal' && task.targetId === gated.id);
  const correction = { ...transition, customValues: { [qualification.id]: false } };
  const moved = await checkStageRoles(settings, transition, async () => {
    const invalid = await crm(422, 'PATCH', transition);
    assert.deepEqual(invalid.missingStageFields, ['Qualification confirmed'], 'Report the missing field and accept a zero expected value');
    assert.deepEqual(await readDeal(), gated, 'Rejected Member transition preserves the persisted deal');
    assert.deepEqual(await history(), beforeEvents, 'Rejected transition writes no stage history');
    assert.deepEqual(await readTasks(), [], 'Rejected transition creates no follow-up');
    const saved = await crm(200, 'PATCH', correction);
    await crm(409, 'PATCH', correction);
    await crm(200, 'PATCH', { ...correction, version: saved.version });
    return saved;
  });
  assert.deepEqual(await readDeal(), moved, 'Corrected deal persists unchanged after retry');
  const events = await history();
  assert.equal(events.length, beforeEvents.length + 1);
  assert.equal(events.at(-1).toStage, 'Proposal');
  const tasks = await readTasks();
  assert.equal(tasks.length, 1, 'Corrected and retried transition writes one follow-up');
  assert.equal(tasks[0].assigneeId, profile.user.id);
  assert.equal(tasks[0].dueDate, new Date(Date.parse(events.at(-1).changedAt) + 2 * 86400_000).toISOString().slice(0, 10));
  const fields = await (await request('/api/custom-fields', 200)).json();
  assert.deepEqual(fields.stageRequirements.Proposal, fieldKeys);
  assert.ok(fields.values.some(item => item.fieldId === qualification.id && item.recordId === gated.id && item.value === false));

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
    assert.deepEqual((await (await request('/api/custom-fields', 200)).json()).stageRequirements, {});
    await crm(404, 'PATCH', { ...correction, version: moved.version });
    await crm(404, 'GET', undefined, '?intake=' + deal.id);
    await crm(404, 'POST', input);
    await crm(404, 'PATCH', { type: 'task', id: intake.taskId, version: 1, assigneeId: profile.user.id });
    workspaceId = workspace.id;
  }
  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const closure = await (await request('/api/custom-fields', 201, 'POST', {
      objectType: 'deal', kind: 'text', name: 'Closure qualification', required: false, unique: false,
    })).json();
    await request('/api/custom-fields', 200, 'PATCH', { action: 'stageRequirements', stage: 'Lost', fieldKeys: [closure.id] });
    const person = await crm(201, 'POST', { type: 'person', name: 'Fictional browser prospect', companyId: company.id });
    const supportModule = '/clone-browser.mjs';
    const { checkHostedIntake } = await import(supportModule);
    const browserDeal = await stageDeal('Fictional proposal browser correction');
    await checkHostedIntake({ origin: origin.origin, cookie, workspaceId, company, person, user: profile.user.id, readCrm: () => crm(200), browserDeal });
  }
  reference += '; stage requirements reject atomically and persist zero/false with one follow-up across retries; lead intake replay and both handoff outcomes';
} finally {
  await request('/api/auth', 200, 'POST', { action: 'logout' });
}

await writeFile(process.argv[2], JSON.stringify({ database: { status: 'passed', reference }, auth: { status: 'passed', reference: 'native verified identity and Folio session' }, email: { status: 'passed', reference: 'received Folio verification HTML/plain and redeemed native code' } }));
