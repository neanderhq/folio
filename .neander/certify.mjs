// Verify the exact Folio revision through its public staging origin.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
assert.equal(origin.protocol, 'https:');
assert.equal(origin.href, origin.origin + '/');

const editor = { address: process.env.NEANDER_CERTIFICATION_EDITOR_INBOX, token: process.env.NEANDER_CERTIFICATION_EDITOR_MAIL_TOKEN };
const reviewer = { address: process.env.NEANDER_CERTIFICATION_REVIEWER_INBOX, token: process.env.NEANDER_CERTIFICATION_REVIEWER_MAIL_TOKEN };
const observer = { address: process.env.NEANDER_CERTIFICATION_OBSERVER_INBOX, token: process.env.NEANDER_CERTIFICATION_OBSERVER_MAIL_TOKEN };
for (const inbox of [editor, reviewer, observer]) assert.ok(inbox.address && inbox.token, 'Require separate run-scoped teammate inboxes');
assert.equal(new Set([process.env.NEANDER_CERTIFICATION_INBOX, editor.address, reviewer.address, observer.address]).size, 4);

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

async function checkStageRoles(settings, transition, asMember, pipeline, admin) {
  const { address, token } = editor;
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
    await request('/api/pipelines', 403, 'POST', pipeline);
    await request('/api/crm', 200);
    await request('/api/custom-fields', 403, 'PATCH', settings);
    await request('/api/crm', 403, 'PATCH', { ...transition, version: moved.version, stage: 'Discovery' });
    const territoryFixture = await verifyIntakeRouting({ admin, adminCookie, memberCookie, address });
    const teamFixture = await verifyDealTeamScope({ adminCookie, memberCookie, address });
    await request('/api/auth', 200, 'POST', { action: 'logout' });
    return { moved, territoryFixture, teamFixture };
  } finally {
    cookie = adminCookie;
  }
}

async function verifyDealTeamScope({ adminCookie, memberCookie, address }) {
  const home = workspaceId;
  const { address: secondAddress, token: mailAccess } = reviewer;
  const json = async (...args) => (await request(...args)).json();
  const crm = (status = 200, method = 'GET', body) => json('/api/crm', status, method, body);
  const team = (action, status, body) => json('/api/sales-teams', status, 'POST', { action, ...body });
  async function invite(email) {
    cookie = adminCookie;
    const invitation = await json('/api/invitations', 201, 'POST', { action: 'invite', email, role: 'Member' });
    const link = new URL(invitation.inviteUrl);
    assert.equal(link.origin, origin.origin);
    return link.searchParams.get('invite');
  }
  try {
    cookie = adminCookie;
    const { workspace } = await json('/api/auth', 201, 'POST', { action: 'createWorkspace', name: 'Fictional sales teams' });
    workspaceId = workspace.id;
    const inviteA = await invite(address);
    const inviteB = await invite(secondAddress);
    cookie = memberCookie;
    await request('/api/invitations', 200, 'POST', { action: 'accept', token: inviteA });
    const { user: memberA } = await json('/api/auth', 200);
    cookie = undefined;
    const secondCookie = await verifiedSession(secondAddress, mailAccess);
    cookie = secondCookie;
    await request('/api/invitations', 200, 'POST', { action: 'accept', token: inviteB });
    const { user: memberB } = await json('/api/auth', 200);

    cookie = adminCookie;
    const a = await team('save', 201, { name: 'Fictional Team A', memberIds: [memberA.id] });
    const b = await team('save', 201, { name: 'Fictional Team B', memberIds: [memberB.id] });
    const company = await crm(201, 'POST', { type: 'company', name: 'Fictional sales company' });
    const person = await crm(201, 'POST', { type: 'person', name: 'Fictional sales contact', companyId: company.id });
    const newDeal = (name, valueCents) => crm(201, 'POST', {
      type: 'deal', name, companyId: company.id, personId: person.id, stage: 'Lead', owner: 'Fictional owner', valueCents,
    });
    let alpha = await newDeal('Fictional sales Alpha', 100);
    let beta = await newDeal('Fictional sales Beta', 200);
    const shared = await newDeal('Fictional sales Shared', 400);
    const note = await crm(201, 'POST', { type: 'note', targetType: 'deal', targetId: alpha.id, body: 'Fictional linked note' });
    const task = await crm(201, 'POST', {
      type: 'task', targetType: 'deal', targetId: alpha.id, title: 'Fictional linked task', assigneeId: memberA.id,
    });
    const transferTask = await crm(201, 'POST', {
      type: 'task', targetType: 'deal', targetId: alpha.id, title: 'Fictional transfer task', assigneeId: memberB.id,
    });
    const { list } = await json('/api/lists', 201, 'POST', {
      action: 'create', name: 'Fictional shared sales list', objectType: 'deal', visibility: 'shared',
    });
    for (const deal of [alpha, beta, shared]) {
      await request('/api/lists', 201, 'POST', { action: 'addEntry', listId: list.id, recordId: deal.id });
    }
    const scope = (deal, teamId, status = 200) => team('assign', status, { dealId: deal.id, version: deal.version, teamId });
    alpha = await scope(alpha, a.id);
    beta = await scope(beta, b.id);

    const matrix = {};
    async function checkRole(label, session, expected, linked, openTotal) {
      cookie = session;
      const records = await crm();
      const expectedIds = expected.map(deal => deal.id);
      for (const [name, result] of [
        ['CRM search data', records.deals.map(deal => deal.id)],
        ['saved list', (await json('/api/lists?listId=' + list.id, 200)).entries.map(entry => entry.recordId)],
        ['report drill-down', (await json('/api/reports?metric=open&currency=USD', 200)).deals.map(deal => deal.id)],
      ]) assert.deepEqual(result.sort((x, y) => x - y), [...expectedIds].sort((x, y) => x - y), `${label}: ${name}`);
      const report = await json('/api/reports', 200);
      assert.equal(report.currencies.find(currency => currency.currency === 'USD').open.valueCents, openTotal, label + ': report total');
      assert.deepEqual(records.notes.map(row => row.id), linked ? [note.id] : [], label + ': linked notes');
      assert.deepEqual(records.tasks.map(row => row.id), linked ? [task.id, transferTask.id] : [], label + ': linked tasks');
      const csv = await (await request('/api/csv?type=deals', 200)).text();
      for (const deal of [alpha, beta, shared]) assert.equal(csv.includes(deal.name), expectedIds.includes(deal.id), label + ': deal export');
      for (const deal of [alpha, beta, shared]) {
        const status = expectedIds.includes(deal.id) ? 200 : 404;
        await request('/api/deals/history?dealId=' + deal.id, status);
        await request('/api/records/lifecycle?action=resolve&type=deal&id=' + deal.id, status);
      }
      matrix[label] = expected.map(deal => deal.name.replace('Fictional sales ', '')).join('+');
    }

    await checkRole('admin', adminCookie, [alpha, beta, shared], true, 700);
    const patch = (deal, status) => crm(status, 'PATCH', { type: 'deal', id: deal.id, version: deal.version, owner: 'Fictional updated owner' });
    await patch(alpha, 404);
    cookie = memberCookie;
    await scope(alpha, b.id, 403);
    await patch(beta, 404);
    alpha = await patch(alpha, 200);
    await checkRole('team A before', memberCookie, [alpha, shared], true, 500);
    const inboxBefore = await json('/api/productivity', 200);
    assert.equal(inboxBefore.unreadCount, 1);
    const notice = inboxBefore.notifications.find(item => item.taskId === task.id);
    assert.ok(notice, 'Team A sees the linked notification before transfer.');
    await checkRole('team B before', secondCookie, [beta, shared], false, 600);
    await patch(alpha, 404);
    assert.equal((await json('/api/productivity', 200)).unreadCount, 0, 'Team B does not see its notification before transfer.');
    beta = await patch(beta, 200);
    cookie = adminCookie;
    alpha = await scope(alpha, b.id);

    await checkRole('team A after', memberCookie, [shared], false, 400);
    await patch(alpha, 404);
    await crm(404, 'PATCH', { type: 'note', id: note.id, version: note.version, body: 'No longer writable' });
    const after = await json('/api/productivity', 200);
    assert.equal(after.unreadCount, 0);
    assert.deepEqual(after.notifications, []);
    await request('/api/productivity', 404, 'PATCH', { id: notice.id });
    await checkRole('team B after', secondCookie, [alpha, beta, shared], true, 700);
    const newInbox = await json('/api/productivity', 200);
    assert.equal(newInbox.unreadCount, 1);
    assert.deepEqual(newInbox.notifications.map(item => item.taskId), [transferTask.id]);
    alpha = await crm(200, 'PATCH', { type: 'deal', id: alpha.id, version: alpha.version, owner: 'Fictional Team B owner' });
    await crm(200, 'PATCH', { type: 'task', id: task.id, version: task.version, title: 'Fictional Team B task' });
    cookie = adminCookie;
    await request('/api/auth', 200, 'POST', { action: 'setMember', email: secondAddress, role: 'Viewer' });
    await checkRole('viewer', secondCookie, [shared], false, 400);
    assert.equal((await json('/api/productivity', 200)).unreadCount, 0);
    await patch(shared, 403);
    cookie = adminCookie;
    workspaceId = home;
    await request('/api/records/lifecycle?action=resolve&type=deal&id=' + alpha.id, 404);
    await scope(alpha, b.id, 404);
    assert.equal((await crm()).deals.some(deal => deal.id === alpha.id), false);
    return { workspaceId: workspace.id, name: alpha.name, dealId: alpha.id, sharedName: shared.name, sharedId: shared.id, matrix };
  } finally {
    cookie = memberCookie;
    workspaceId = home;
  }
}

async function verifyIntakeRouting({ admin, adminCookie, memberCookie, address }) {
  const home = workspaceId;
  const crm = async (status, method = 'GET', body, query = '') =>
    (await request('/api/crm' + query, status, method, body)).json();
  const roster = (name, memberIds, status = 200) => request('/api/intake-territories', status, 'POST', {
    action: 'save', name, memberIds, version: null,
  });
  try {
    cookie = adminCookie;
    const { workspace } = await (await request('/api/auth', 201, 'POST', {
      action: 'createWorkspace', name: 'Fictional territory intake',
    })).json();
    workspaceId = workspace.id;
    const invitation = await (await request('/api/invitations', 201, 'POST', {
      action: 'invite', email: address, role: 'Member',
    })).json();
    const invite = new URL(invitation.inviteUrl);
    assert.equal(invite.origin, origin.origin);
    const token = invite.searchParams.get('invite');
    assert.ok(token, 'Territory workspace invitation token');
    cookie = memberCookie;
    await request('/api/invitations', 200, 'POST', { action: 'accept', token });
    const { user: member } = await (await request('/api/auth', 200)).json();
    const north = 'Fictional North', south = 'Fictional South';
    await roster(north, [admin.id, member.id], 403);
    cookie = adminCookie;
    await roster(north, [admin.id, member.id]);
    await roster(south, [member.id]);
    const company = await crm(201, 'POST', { type: 'company', name: 'Fictional routing company' });
    const person = await crm(201, 'POST', { type: 'person', companyId: company.id, name: 'Fictional routing contact' });
    const input = (territory, label, assigneeId) => ({
      type: 'intake', preparedBy: admin.id, requestId: randomUUID(), companyId: company.id, personId: person.id,
      name: 'Fictional routed enquiry ' + label, dueDate: '2027-03-05', territory, assigneeId,
    });
    const firstInput = input(north, '1', member.id);
    const first = await crm(201, 'POST', firstInput);
    assert.deepEqual(await crm(200, 'POST', firstInput), first, 'Replay preserves the original owner and intake IDs');
    const other = await crm(201, 'POST', input(south, 'South'));
    const second = await crm(201, 'POST', input(north, '2'));
    const third = await crm(201, 'POST', input(north, '3'));
    assert.deepEqual([first.assignedOwnerId, second.assignedOwnerId, third.assignedOwnerId, other.assignedOwnerId],
      [admin.id, member.id, admin.id, member.id], 'Each territory rotates independently and replay consumes no slot');
    const concurrent = await Promise.all(['4', '5'].map(label => crm(201, 'POST', input(north, label))));
    assert.deepEqual(concurrent.map(row => row.assignedOwnerId).sort(), [admin.id, member.id].sort(),
      'Concurrent intakes use distinct slots in the rotation');

    const records = await crm(200);
    for (const result of [first, other, second, third, ...concurrent]) {
      const saved = await crm(200, 'GET', undefined, '?intake=' + result.dealId);
      assert.deepEqual(saved, result, 'Routing receipt survives a fresh read');
      assert.equal(saved.routingReason, 'Territory rotation: ' + (result === other ? south : north) + '.');
      const deal = records.deals.find(row => row.id === result.dealId);
      assert.equal(deal.owner, (result.assignedOwnerId === admin.id ? admin.email : member.email).slice(0, 80));
      assert.equal(records.deals.filter(row => row.name === deal.name).length, 1);
      assert.deepEqual(records.tasks.filter(row => row.targetType === 'deal' && row.targetId === deal.id)
        .map(row => [row.id, row.assigneeId]), [[result.taskId, result.assignedOwnerId]], 'One first task belongs to the routed owner');
    }
    const missing = await crm(201, 'POST', input('Fictional Unlisted', 'Unlisted', member.id));
    assert.equal(missing.assignedOwnerId, member.id);
    assert.equal(missing.routingReason, 'Manual fallback: no roster for Fictional Unlisted.');
    await request('/api/auth', 200, 'POST', { action: 'setMember', email: address, role: 'Viewer' });
    const eligible = await crm(201, 'POST', input(north, 'Skip inactive'));
    assert.equal(eligible.assignedOwnerId, admin.id, 'Downgraded member is skipped');
    await crm(409, 'POST', input(south, 'No fallback'));
    const fallback = await crm(201, 'POST', input(south, 'No eligible members', admin.id));
    assert.equal(fallback.assignedOwnerId, admin.id);
    assert.equal(fallback.routingReason, 'Manual fallback: no eligible members in Fictional South.');
    cookie = memberCookie;
    await request('/api/intake-territories', 403);
    await roster(north, [admin.id], 403);
    await crm(403, 'POST', { ...input(north, 'Viewer'), preparedBy: member.id });
    await crm(403, 'GET', undefined, '?intake=' + first.dealId);
    cookie = adminCookie;
    for (const [result, outcome] of [[first, 'Booked'], [third, 'Taken over']]) {
      const handoff = await crm(200, 'PATCH', { type: 'intake', id: result.dealId, outcome, reason: 'Fictional routing handoff' });
      assert.equal(handoff.outcome, outcome);
      assert.equal(handoff.routingReason, result.routingReason);
      assert.ok(handoff.cancelledAt, 'Handoff cancels the first reminder');
    }
    return { workspaceId, dealId: second.dealId, name: 'Fictional routed enquiry 2', routingReason: second.routingReason };
  } finally {
    workspaceId = home;
    cookie = memberCookie;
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
      if (item.subject !== 'Verify your email for Neander CRM') continue;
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

const noteHeader = 'targetType,targetId,sourceNoteId,body,sourceTimestamp';
async function noteCsv(lines, action = 'preview', review, expected = 200) {
  const form = new FormData();
  form.set('type', 'notes');
  form.set('action', action);
  form.set('mapping', JSON.stringify(Object.fromEntries(noteHeader.split(',').map(field => [field, field]))));
  form.set('file', new Blob([[noteHeader, ...lines].join('\n')], { type: 'text/csv' }), 'fictional-notes.csv');
  if (review) form.set('review', review);
  return (await request('/api/csv', expected, 'POST', form)).json();
}

async function verifyViewer(lines, review, ordinary, importedHistoryPath) {
  // Give the colleague a separate verified account and mailbox on the disposable mail service.
  const { address, token } = observer;
  const adminCookie = cookie;
  try {
    const invitation = await (await request('/api/invitations', 201, 'POST', {
      action: 'invite', email: address, role: 'Viewer',
    })).json();
    const invite = new URL(invitation.inviteUrl);
    assert.equal(invite.origin, origin.origin);
    const inviteToken = invite.searchParams.get('invite');
    assert.ok(inviteToken, 'Viewer invitation has an acceptance token');
    cookie = undefined;
    cookie = await verifiedSession(address, token);
    try {
      await request('/api/crm', 404);
      await request('/api/invitations', 200, 'POST', { action: 'accept', token: inviteToken });
      const profile = await (await request('/api/auth', 200)).json();
      assert.equal(profile.workspaces.find(item => item.id === workspaceId)?.role, 'Viewer');
      await noteCsv(lines, 'preview', undefined, 403);
      await noteCsv(lines, 'import', review, 403);
      const { notes } = await (await request('/api/crm', 200)).json();
      assert.deepEqual(notes, ordinary, 'Viewer still sees ordinary notes');
      await request(importedHistoryPath, 404);
      await request(`/api/records/history?type=note&id=${ordinary[0].id}`, 200);
    } finally {
      await request('/api/auth', 200, 'POST', { action: 'logout' });
    }
  } finally {
    cookie = adminCookie;
  }
}

async function verifyNoteImport(company) {
  const record = async body => (await request('/api/crm', 201, 'POST', body)).json();
  const read = async () => (await (await request('/api/crm', 200)).json()).notes;
  const contact = await record({ type: 'person', companyId: company.id, name: 'Fictional contact' });
  const deal = await record({ type: 'deal', companyId: company.id, personId: contact.id, name: 'Fictional deal', owner: 'Fictional owner', stage: 'Lead', valueCents: 0 });
  const archived = await record({ type: 'person', companyId: company.id, name: 'Fictional archived contact' });
  await request('/api/records/lifecycle', 200, 'DELETE', { type: 'person', id: archived.id, version: archived.version });
  await record({ type: 'note', targetType: 'person', targetId: contact.id, body: 'Current contact note' });
  await record({ type: 'note', targetType: 'deal', targetId: deal.id, body: 'Current deal note' });
  const homeWorkspace = workspaceId;
  const other = await (await request('/api/auth', 201, 'POST', { action: 'createWorkspace', name: 'Fictional notes isolation ' + run })).json();
  workspaceId = other.workspace.id;
  let foreign;
  try {
    const otherCompany = await record({ type: 'company', name: 'Fictional other company' });
    foreign = await record({ type: 'person', companyId: otherCompany.id, name: 'Fictional private contact' });
  } finally {
    workspaceId = homeWorkspace;
  }

  const lines = [
    `person,${contact.id},contact-only,Old contact note,2019-01-01T00:00:00Z`,
    `deal,${deal.id},deal-only,Old deal note,2019-01-01T00:00:00Z`,
    `person,${contact.id},shared,Old shared note,2020-01-01T00:00:00Z`,
    `deal,${deal.id},shared,Old shared note,2020-01-01T00:00:00Z`,
    `person,${contact.id},shared,Old shared note,2020-01-01T00:00:00Z`,
    `person,${archived.id},archived,Unwritable,`,
    `person,${foreign.id},foreign,Unwritable,`,
    'deal,2147483647,missing,Unwritable,',
  ];
  const before = await read();
  const preview = await noteCsv(lines);
  assert.deepEqual(preview.noteCounts, { created: 4, unchanged: 0, rejected: 4 }, 'Notes preview totals');
  assert.match(preview.outcomes[4].message, /Repeated/, 'Duplicate mapping');
  assert.match(preview.outcomes[5].message, /archived/, 'Archived target');
  assert.equal(preview.outcomes[6].message, preview.outcomes[7].message, 'Foreign and missing targets are indistinguishable');
  assert.equal(preview.outcomes[6].targetName, undefined, 'No foreign target name in preview');
  assert.deepEqual(await read(), before, 'Notes preview writes nothing');
  await noteCsv(['"incomplete'], 'preview', undefined, 400);
  await noteCsv(lines, 'import', undefined, 409);
  const imported = await noteCsv(lines, 'import', preview.review);
  assert.deepEqual(imported.noteCounts, preview.noteCounts, 'Reconcile created and rejected rows');
  assert.deepEqual(imported.byTarget[`person:${contact.id}`], { created: 2, unchanged: 0, rejected: 1 });
  assert.deepEqual(imported.byTarget[`deal:${deal.id}`], { created: 2, unchanged: 0, rejected: 0 });
  const saved = await read();
  assert.equal(saved.length, before.length + 4, 'Only confirmed rows were added');
  const timeline = (type, id) => saved.filter(note => note.targetType === type && note.targetId === id).map(note => note.body);
  assert.deepEqual(timeline('person', contact.id), ['Old contact note', 'Old shared note', 'Current contact note'], 'Reloaded contact timeline');
  assert.deepEqual(timeline('deal', deal.id), ['Old deal note', 'Old shared note', 'Current deal note'], 'Reloaded deal timeline');
  const id = imported.outcomes[2].id;
  const historyPath = `/api/records/history?type=note&id=${id}`;
  const history = await (await request(historyPath, 200)).json();
  assert.equal(history.changes[0].actorEmail, email, 'The current user owns the import audit entry');
  assert.equal(history.changes[0].changes['Source timestamp'].to, '2020-01-01T00:00:00.000Z');
  const retry = await noteCsv(lines, 'import', preview.review);
  assert.deepEqual(retry.noteCounts, { created: 0, unchanged: 4, rejected: 4 }, 'Identical retry');
  const changed = [`person,${contact.id},shared,Changed note,2020-01-01T00:00:00Z`];
  const conflict = await noteCsv(changed);
  assert.match(conflict.outcomes[0].message, /conflicting/, 'Changed content for a saved source ID is rejected');
  assert.deepEqual((await noteCsv(changed, 'import', conflict.review)).noteCounts, { created: 0, unchanged: 0, rejected: 1 });
  await noteCsv([...lines, '"incomplete'], 'import', preview.review, 400);
  assert.deepEqual(await read(), saved, 'Retry, conflicts and malformed commits preserve the saved timeline');
  await verifyViewer(lines, preview.review, before, historyPath);

  workspaceId = other.workspace.id;
  try {
    await noteCsv(lines, 'import', preview.review, 409);
    assert.equal((await read()).length, 0, 'No rows persisted across workspace boundaries');
    await request(historyPath, 404);
  } finally {
    workspaceId = homeWorkspace;
  }
}

async function checkNamedPipelines(crm, company, person, adminId) {
  const configure = async (body, status = 200) => (await (await request('/api/pipelines', status, 'POST', body)).json()).pipeline;
  const outcomeStages = [{ name: 'Won', outcome: 'won' }, { name: 'Lost', outcome: 'lost' }];
  const first = await configure({ name: 'Home service', stages: [
    { name: 'Site scheduled', outcome: 'open' }, { name: 'Work reviewed', outcome: 'open' }, ...outcomeStages,
  ] });
  const second = await configure({ name: 'Carrier onboarding', stages: [
    { name: 'Documents collected', outcome: 'open' }, { name: 'Dispatch approved', outcome: 'open' }, ...outcomeStages,
  ] });
  const create = (name, pipeline) => crm(201, 'POST', { type: 'deal', name, companyId: company.id, personId: person.id,
    owner: 'Fictional owner', pipelineId: pipeline.id, stage: pipeline.stages[0].id, valueCents: 1000 });
  const firstDeal = await create('Fictional service deal', first);
  const secondDeal = await create('Fictional carrier deal', second);
  const readHistory = async (id) => (await (await request('/api/deals/history?dealId=' + id, 200)).json()).events;
  const rule = { name: 'Service review follow-up', title: 'Confirm fictional service', assigneeId: adminId, offsetDays: 1,
    timeZone: 'UTC', enabled: true, stage: first.stages[1].id };
  await request('/api/followups', 200, 'POST', rule);
  const transition = { type: 'deal', id: firstDeal.id, version: firstDeal.version, stage: second.stages[1].id };
  const before = await crm(200);
  const history = await readHistory(firstDeal.id);
  await crm(400, 'PATCH', transition);
  assert.deepEqual(await crm(200), before, 'Foreign stage cannot change the deal or create a follow-up');
  assert.deepEqual(await readHistory(firstDeal.id), history, 'Foreign stage creates no history');
  await configure({ ...first, stages: first.stages.slice(1) }, 409);
  const moved = await crm(200, 'PATCH', { ...transition, stage: first.stages[1].id });
  assert.equal(moved.stage, first.stages[1].id);
  const after = await crm(200);
  assert.ok(after.tasks.some(task => task.targetId === firstDeal.id && task.title === rule.title));
  const [lead, review, won, lost] = first.stages;
  const renamed = await configure({ ...first, stages: [{ ...review, name: 'Work checked' }, lead, won, lost] });
  assert.deepEqual(renamed.stages.map(stage => stage.id), [review.id, lead.id, won.id, lost.id]);
  assert.equal((await readHistory(firstDeal.id)).at(-1).toLabel, 'Home service · Work reviewed');
  const home = workspaceId;
  const other = await (await request('/api/auth', 201, 'POST', { action: 'createWorkspace', name: 'Fictional pipeline isolation ' + run })).json();
  try {
    workspaceId = other.workspace.id;
    await configure({ ...renamed, name: 'Foreign pipeline change' }, 400);
    assert.equal((await crm(200)).pipelines.length, 1);
  } finally {
    workspaceId = home;
  }
  return { first: renamed, firstDeal, second, secondDeal };
}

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
    await verifyNoteImport(company);
  } finally {
    await request('/api/crm', 200, 'DELETE', { type: 'note', id: note.id, version: note.version });
  }
  const crm = async (status, method = 'GET', body, query = '') => (await request('/api/crm' + query, status, method, body)).json();
  const stagePerson = await crm(201, 'POST', { type: 'person', name: 'Fictional stage contact', companyId: company.id });
  const namedPipelines = await checkNamedPipelines(crm, company, stagePerson, profile.user.id);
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
  const { moved, territoryFixture, teamFixture } = await checkStageRoles(settings, transition, async () => {
    const proposal = { type: 'deal', name: 'Fictional direct proposal', companyId: company.id,
      personId: stagePerson.id, stage: 'Proposal', owner: 'Fictional owner', valueCents: 0 };
    const invalidCreate = await crm(422, 'POST', proposal);
    assert.deepEqual(invalidCreate.missingStageFields, ['Qualification confirmed']);
    assert.ok(!(await crm(200)).deals.some(deal => deal.name === proposal.name), 'Rejected Member create leaves no deal');
    const created = await crm(201, 'POST', { ...proposal, customValues: { [qualification.id]: false } });
    assert.equal(created.stage, 'Proposal');
    const createdHistory = await (await request('/api/deals/history?dealId=' + created.id, 200)).json();
    assert.deepEqual(createdHistory.events.map(event => [event.fromStage, event.toStage]), [[null, 'Proposal']]);
    const createdFields = await (await request('/api/custom-fields', 200)).json();
    assert.ok(createdFields.values.some(item => item.fieldId === qualification.id
      && item.recordId === created.id && item.value === false), 'Member create persists the supplied qualification');
    const invalid = await crm(422, 'PATCH', transition);
    assert.deepEqual(invalid.missingStageFields, ['Qualification confirmed'], 'Report the missing field and accept a zero expected value');
    assert.deepEqual(await readDeal(), gated, 'Rejected Member transition preserves the persisted deal');
    assert.deepEqual(await history(), beforeEvents, 'Rejected transition writes no stage history');
    assert.deepEqual(await readTasks(), [], 'Rejected transition creates no follow-up');
    const saved = await crm(200, 'PATCH', correction);
    await crm(409, 'PATCH', correction);
    await crm(200, 'PATCH', { ...correction, version: saved.version });
    return saved;
  }, namedPipelines.first, profile.user);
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

  const batchPath = '/api/crm?view=stage-batch';
  const batch = async body => (await request(batchPath, 200, 'PATCH', body)).json();
  const latest = async () => (await (await request(batchPath, 200)).json()).receipt;
  const person = await (await request('/api/crm', 201, 'POST', {
    type: 'person', name: 'Fictional certification contact', companyId: company.id,
  })).json();
  const newDeal = async (name, customValues) => {
    const { id, version } = await (await request('/api/crm', 201, 'POST', {
      type: 'deal', name, companyId: company.id, personId: person.id,
      stage: 'Lead', owner: 'Fictional owner', valueCents: 0, customValues,
    })).json();
    return { id, version };
  };
  const firstBatchDeal = await newDeal('Certification batch first');
  const alsoMoved = await newDeal('Certification batch second');
  const stale = await newDeal('Certification batch stale');
  const invalid = await newDeal('Certification batch invalid');
  const unrelated = await newDeal('Certification unrelated');
  const title = 'Fictional batch follow-up';
  await request('/api/followups', 200, 'POST', {
    name: title, stage: 'Lost', title, assigneeId: profile.user.id, offsetDays: 1, timeZone: 'UTC', enabled: true,
  });
  const selected = [firstBatchDeal, alsoMoved, stale, invalid];
  const records = selected.map((row, i) => ({ ...row, lostReason: i === 3 ? '' : 'Fictional project ended' }));
  const batchHistory = async row => (await (await request('/api/deals/history?dealId=' + row.id, 200)).json()).events;
  const beforeBatch = await crm(200);
  const histories = await Promise.all([...selected, unrelated].map(batchHistory));
  const preview = await batch({ mode: 'preview', stage: 'Lost', records });
  assert.deepEqual(preview.results.map(row => row.status), ['ready', 'ready', 'ready', 'blocked']);
  assert.match(preview.results[3].message, /Lost reason/);
  assert.deepEqual(await crm(200), beforeBatch);
  assert.deepEqual(await Promise.all([...selected, unrelated].map(batchHistory)), histories);
  assert.equal(await latest(), null);
  await request('/api/crm', 200, 'PATCH', { type: 'deal', ...stale, owner: 'Changed after preview' });

  const confirmation = {
    mode: 'confirm', stage: 'Lost', batchId: randomUUID(),
    records: records.map((row, index) => ({ ...row, approved: preview.results[index].status === 'ready' })),
  };
  const batchReceipt = await batch(confirmation);
  assert.deepEqual(batchReceipt.results.map(row => row.status), ['moved', 'moved', 'blocked', 'blocked']);
  assert.match(batchReceipt.results[2].message, /changed since/);
  assert.match(batchReceipt.results[3].message, /Lost reason/);
  assert.deepEqual(await batch(confirmation), batchReceipt);
  assert.deepEqual(await latest(), batchReceipt);
  const afterBatch = await crm(200);
  for (const [i, row] of [firstBatchDeal, alsoMoved].entries()) {
    const saved = afterBatch.deals.find(item => item.id === row.id);
    assert.equal(saved.stage, 'Lost');
    assert.equal(saved.version, row.version + 1);
    assert.equal(saved.lostReason, records[i].lostReason);
    assert.equal(afterBatch.tasks.filter(task => task.targetType === 'deal' && task.targetId === row.id && task.title === title).length, 1);
    const events = await batchHistory(row);
    assert.equal(events.length, histories[i].length + 1);
    assert.equal(events.at(-1).toStage, 'Lost');
  }
  assert.deepEqual(afterBatch.deals.find(row => row.id === unrelated.id), beforeBatch.deals.find(row => row.id === unrelated.id));
  assert.deepEqual(afterBatch.deals.find(row => row.id === invalid.id), beforeBatch.deals.find(row => row.id === invalid.id));
  assert.equal(afterBatch.deals.find(row => row.id === stale.id).stage, 'Lead');
  assert.deepEqual(await Promise.all([stale, invalid, unrelated].map(batchHistory)), histories.slice(2));
  reference += `; stage batch:${batchReceipt.batchId} (read-only preview, two Lost moves with follow-ups, stale and invalid rows, stable replay and saved results)`;

  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const closure = await (await request('/api/custom-fields', 201, 'POST', {
      objectType: 'deal', kind: 'text', name: 'Closure qualification', required: false, unique: false,
    })).json();
    await request('/api/custom-fields', 200, 'PATCH', { action: 'stageRequirements', stage: 'Lost', fieldKeys: [closure.id] });
    const person = await crm(201, 'POST', { type: 'person', name: 'Fictional browser prospect', companyId: company.id });
    const supportModule = '/clone-browser.mjs';
    const { checkHostedIntake } = await import(supportModule);
    const browserDeal = await stageDeal('Fictional proposal browser correction');
    const batchName = 'Fictional browser batch deal';
    const qualified = { [closure.id]: 'Fictional review complete' };
    const batchDeals = [await newDeal(batchName, qualified), await newDeal(batchName, qualified), await newDeal(batchName)];
    const makeStale = ({ id, version }) => crm(200, 'PATCH', { type: 'deal', id, version, owner: 'Changed during browser preview' });
    await checkHostedIntake({
      origin: origin.origin, cookie, workspaceId, company, person, user: profile.user.id, readCrm: () => crm(200), browserDeal,
      stageBatch: { name: batchName, deals: batchDeals, unrelated, makeStale }, namedPipelines, territoryFixture, teamFixture,
    });
  }
  reference += '; deal scope role matrix ' + JSON.stringify(teamFixture.matrix) + ', linked activity, notification revocation, list, export, totals, direct access, and transfer';
  reference += '; distinct named pipelines, scoped move and follow-ups, history rename snapshots and retirement guard; stage requirements reject incomplete Member creates and moves, persist zero/false, and generate one move follow-up across retries; lead intake replay and both handoff outcomes; territory intake rotation across two rosters, one persisted owner and task, routing reason, replay, concurrent assignment, inactive exclusion, manual fallback and Viewer denial';
} finally {
  await request('/api/auth', 200, 'POST', { action: 'logout' });
}

await writeFile(process.argv[2], JSON.stringify({ database: { status: 'passed', reference: `${reference}; Notes CSV preview, reconciliation, chronological timelines, retries, workspace isolation and Viewer read/write boundaries` }, auth: { status: 'passed', reference: 'native verified identities and Folio sessions for Admin and Viewer' }, email: { status: 'passed', reference: 'received Folio verification HTML/plain and redeemed native code' } }));
