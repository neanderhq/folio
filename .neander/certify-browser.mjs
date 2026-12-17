import assert from 'node:assert/strict';

/** Run with a disposable signed-in browser and existing fictional CRM records. */
export async function checkIntakeRecovery({ page, origin, company, person, user, readCrm }) {
  const navigation = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Lead intake', exact: true });
  const dealName = 'Fictional intake after a lost response';
  const dueDate = '2027-03-05';
  const openIntake = async () => {
    await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
    await page.getByRole('button', { name: 'Lead intake', exact: true }).click();
  };
  if (company.domain) {
    const correctionName = 'Fictional intake with corrected organization';
    await openIntake();
    await dialog.getByLabel('Company name', { exact: true }).fill('Duplicate fictional company');
    await dialog.getByLabel('Company domain · optional', { exact: true }).fill(company.domain);
    await dialog.getByLabel('Contact name', { exact: true }).fill('Preserved fictional contact');
    await dialog.getByLabel('Deal name', { exact: true }).fill(correctionName);
    await dialog.getByLabel('Follow-up owner', { exact: true }).selectOption(user);
    await dialog.getByLabel('Due date', { exact: true }).fill(dueDate);
    await dialog.getByRole('button', { name: 'Create intake', exact: true }).click();
    await dialog.getByRole('alert').filter({ hasText: 'Choose the existing company with this domain.' }).waitFor();
    assert.equal(await dialog.getByLabel('Deal name', { exact: true }).inputValue(), correctionName);
    assert.equal(await dialog.getByLabel('Contact name', { exact: true }).inputValue(), 'Preserved fictional contact');
    assert.equal(await dialog.getByLabel('Follow-up owner', { exact: true }).inputValue(), user);
    assert.equal(await dialog.getByLabel('Due date', { exact: true }).inputValue(), dueDate);
    await dialog.getByLabel('Company', { exact: true }).selectOption(String(company.id));
    await dialog.getByRole('button', { name: 'Create intake', exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Record details', exact: true });
    await details.getByRole('heading', { name: correctionName, exact: true }).waitFor();
    const crm = await readCrm();
    const created = crm.deals.filter(deal => deal.name === correctionName);
    assert.equal(created.length, 1);
    assert.equal(crm.tasks.filter(task => task.targetType === 'deal' && task.targetId === created[0].id).length, 1);
    await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
  }
  await openIntake();
  await dialog.getByLabel('Company', { exact: true }).selectOption(String(company.id));
  await dialog.getByLabel('Contact', { exact: true }).selectOption(String(person.id));
  await dialog.getByLabel('Deal name', { exact: true }).fill(dealName);
  await dialog.getByLabel('Follow-up owner', { exact: true }).selectOption(user);
  await dialog.getByLabel('Due date', { exact: true }).fill(dueDate);

  const crmUrl = new URL('/api/crm', origin).href;
  let committed;
  const dropResponse = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    if (response.status() === 201) committed = await response.json();
    await route.abort();
  };
  await page.route(crmUrl, dropResponse);
  try {
    await dialog.getByRole('button', { name: 'Create intake', exact: true }).click();
    await dialog.getByRole('alert').waitFor();
    assert.ok(committed?.dealId, 'Intake committed before the response was lost');
  } finally {
    await page.unroute(crmUrl, dropResponse);
  }

  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await openIntake();
  const retry = dialog.getByRole('button', { name: 'Retry intake', exact: true });
  await retry.waitFor();
  await page.reload();
  await openIntake();
  await dialog.getByText(dealName, { exact: true }).waitFor();
  const replay = page.waitForResponse(response => response.url() === crmUrl && response.request().method() === 'POST');
  await retry.click();
  const response = await replay;
  assert.equal(response.status(), 200, 'Reload retry replays the original intake');
  assert.equal((await response.json()).dealId, committed.dealId);
  const details = page.getByRole('dialog', { name: 'Record details', exact: true });
  await details.getByRole('heading', { name: dealName, exact: true }).waitFor();
  await details.getByRole('button', { name: 'Close dialog', exact: true }).click();

  await page.reload();
  await navigation.getByRole('button', { name: 'Tasks', exact: true }).click();
  const myTasks = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'My tasks · All', exact: true }) });
  await myTasks.getByRole('button')
    .filter({ has: page.getByText('Lead intake follow-up', { exact: true }) })
    .filter({ has: page.getByText(dealName, { exact: true }) })
    .waitFor();
  const records = await readCrm();
  const matchedDeals = records.deals.filter(deal => deal.name === dealName);
  assert.deepEqual(matchedDeals.map(deal => deal.id), [committed.dealId], 'One persisted intake deal');
  const reminders = records.tasks.filter(task => task.targetType === 'deal' && task.targetId === committed.dealId);
  assert.equal(reminders.length, 1, 'One persisted intake reminder');
  assert.equal(reminders[0].assigneeId, user, 'Reminder belongs to the assignee');
  assert.equal(reminders[0].dueDate, dueDate);
  const recordUrl = new URL(page.url());
  recordUrl.searchParams.set('recordType', 'deal');
  recordUrl.searchParams.set('recordId', String(committed.dealId));
  await page.goto(recordUrl.href);
  await details.getByRole('heading', { name: 'Lead handoff', exact: true }).waitFor();
  await details.getByLabel('Handoff outcome', { exact: true }).selectOption('Booked');
  await details.getByLabel('Handoff reason', { exact: true }).fill('Fictional booking confirmed');
  await details.getByRole('button', { name: 'Record handoff', exact: true }).click();
  await details.getByText('Intake reminder cancelled.', { exact: true }).waitFor();
  await page.reload();
  await details.getByText('Intake reminder cancelled.', { exact: true }).waitFor();
  assert.ok(!(await readCrm()).tasks.some(task => task.id === reminders[0].id), 'Booked stops the original reminder after reload');
  await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await openIntake();
  await dialog.getByRole('button', { name: 'Create intake', exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  console.log('Intake recovery passed: committed response dropped, dialog reopened, original submission replayed after reload, one reminder in My tasks, retry cleared after confirmation.');
}

export async function checkIntakeDraftSignOut({ page, origin, company, person, user, simulateLoadingFailure = false }) {
  const navigation = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Lead intake', exact: true });
  await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
  await page.getByRole('button', { name: 'Lead intake', exact: true }).click();
  await dialog.getByLabel('Company', { exact: true }).selectOption(String(company.id));
  await dialog.getByLabel('Contact', { exact: true }).selectOption(String(person.id));
  await dialog.getByLabel('Deal name', { exact: true }).fill('Fictional pending intake draft');
  await dialog.getByLabel('Follow-up owner', { exact: true }).selectOption(user);
  await dialog.getByLabel('Due date', { exact: true }).fill('2027-03-05');

  const crmUrl = new URL('/api/crm', origin).href;
  const interrupt = route => route.request().method() === 'POST' ? route.abort() : route.fallback();
  await page.route(crmUrl, interrupt);
  try {
    await dialog.getByRole('button', { name: 'Create intake', exact: true }).click();
    await dialog.getByRole('button', { name: 'Retry intake', exact: true }).waitFor();
  } finally {
    await page.unroute(crmUrl, interrupt);
  }
  await page.reload();
  await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
  await page.getByRole('button', { name: 'Lead intake', exact: true }).click();
  await dialog.getByRole('button', { name: 'Retry intake', exact: true }).waitFor();
  const otherTab = await page.context().newPage();
  try {
    if (simulateLoadingFailure) {
      await otherTab.route(crmUrl, route => route.request().method() === 'GET'
        ? route.fulfill({ status: 503, json: { error: 'Fictional workspace loading failure.' } })
        : route.fallback());
    }
    await otherTab.goto(new URL('/', origin).href);
    if (simulateLoadingFailure) {
      await otherTab.getByRole('alert').filter({ hasText: 'Fictional workspace loading failure.' }).waitFor();
    }
    await otherTab.getByRole('button', { name: /, workspace settings$/ }).click();
    await otherTab.getByRole('dialog', { name: 'Workspace settings' }).getByRole('button', { name: 'Sign out', exact: true }).click();
    await otherTab.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
    await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
    await dialog.waitFor({ state: 'hidden' });
    const draftKeys = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('folio.intake.')));
    assert.deepEqual(draftKeys, [], 'Signing out in another tab clears the pending draft');
  } finally {
    await otherTab.close();
  }
}

async function checkStageBatch({ page, readCrm, stageBatch, check }) {
  const navigation = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const openTable = async () => {
    await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
    await page.getByRole('combobox', { name: 'View', exact: true }).click();
    await page.getByRole('option', { name: 'Table', exact: true }).click();
  };
  const { deals, name, unrelated, makeStale } = stageBatch;
  const [moved, stale, invalid] = deals;
  const label = row => name + ' (deal #' + row.id + ')';
  await openTable();
  await page.getByRole('searchbox', { name: 'Search deals' }).fill(name);
  for (const row of deals) {
    await page.getByRole('checkbox', { name: 'Select ' + label(row), exact: true }).check();
  }
  assert.equal(await page.getByRole('checkbox', { name: /^Select / }).count(), deals.length);
  await page.getByRole('button', { name: 'Move selected deals (3)', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Move selected deals', exact: true });
  await dialog.getByLabel('Destination stage').selectOption('Lost');
  for (const row of deals) {
    await dialog.getByLabel('Lost reason for ' + label(row), { exact: true }).fill('Fictional project ended');
  }
  const before = await readCrm();
  await dialog.getByRole('button', { name: 'Preview move', exact: true }).click();
  await dialog.getByRole('heading', { name: '2 of 3 ready to move to Lost', exact: true }).waitFor();
  await dialog.getByText(/Required for Lost: Closure qualification/).waitFor();
  assert.deepEqual(await readCrm(), before, 'Preview leaves deals and tasks unchanged');
  check('filtered-batch-read-only-preview', true);

  await makeStale(stale);
  await dialog.getByRole('button', { name: 'Confirm move for 2 deals', exact: true }).click();
  await page.getByRole('heading', { name: 'Saved results · Lost', exact: true }).waitFor();
  const after = await readCrm();
  assert.equal(after.deals.find(row => row.id === moved.id).stage, 'Lost');
  assert.deepEqual(after.deals.find(row => row.id === unrelated.id), before.deals.find(row => row.id === unrelated.id));
  await page.reload();
  await openTable();
  await page.getByRole('button', { name: 'Last batch results', exact: true }).click();
  const saved = page.getByRole('region', { name: 'Saved outcomes' });
  for (const [row, outcome] of [[moved, 'Stage updated.'], [stale, 'changed since'], [invalid, 'Required for Lost: Closure qualification']]) {
    await saved.getByRole('listitem').filter({ hasText: label(row) }).filter({ hasText: outcome }).waitFor();
  }
  await page.getByRole('dialog', { name: 'Stage batch results', exact: true })
    .getByRole('button', { name: 'Close dialog', exact: true }).click();
  check('batch-results-and-errors-after-reload', true);
  await page.reload();
}

export async function checkHostedIntake({ origin, cookie, workspaceId, company, person, user, readCrm, browserDeal, stageBatch, namedPipelines, territoryFixture, teamFixture }) {
  const runtime = '/certification-browser/probe.mjs';
  const { verifyBrowser } = await import(runtime);
  await verifyBrowser({ origin, cookie, scenario: 'folio-intake-booking-recovery' }, async (page, check) => {
    const start = new URL('/', origin);
    start.searchParams.set('workspace', workspaceId);
    await page.goto(start.href);
    await page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ }).waitFor();
    const navigation = page.getByRole('navigation', { name: 'Workspace', exact: true });
    await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
    const stage = page.getByLabel(`Stage for ${browserDeal.name}`, { exact: true });
    await stage.selectOption('Proposal');
    const correction = page.getByRole('dialog', { name: 'Complete stage change', exact: true });
    await correction.getByRole('alert').filter({ hasText: 'Required for Proposal: Qualification confirmed.' }).waitFor();
    assert.equal(await correction.getByRole('combobox', { name: /^Stage\b/ }).inputValue(), 'Proposal');
    await correction.getByLabel(/Value in currency units/).fill('0');
    await correction.getByRole('combobox', { name: /^Qualification confirmed\b/ }).selectOption('false');
    await correction.getByRole('button', { name: 'Save changes', exact: true }).click();
    await correction.waitFor({ state: 'hidden' });
    await page.reload();
    await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
    assert.equal(await stage.inputValue(), 'Proposal');
    assert.equal((await readCrm()).deals.find(deal => deal.id === browserDeal.id)?.valueCents, 0);
    check('deal-stage-rejection-inline-correction-and-reload', true);

    await page.getByRole('button', { name: browserDeal.name, exact: true }).click();
    const details = page.getByRole('dialog', { name: 'Record details', exact: true });
    await details.getByRole('button', { name: 'Edit deal', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit deal', exact: true });
    const owner = editor.getByLabel('Owner', { exact: true });
    const reason = editor.getByLabel('Lost reason', { exact: true });
    const save = editor.getByRole('button', { name: 'Save changes', exact: true });
    await editor.getByRole('combobox', { name: /^Stage\b/ }).selectOption('Lost');
    await owner.fill('Fictional revised owner');
    await reason.fill('Fictional budget deferred');
    await save.click();
    await editor.getByRole('alert').filter({ hasText: 'Required for Lost: Closure qualification.' }).waitFor();
    assert.equal(await owner.inputValue(), 'Fictional revised owner');
    assert.equal(await reason.inputValue(), 'Fictional budget deferred');
    await editor.getByLabel('Closure qualification', { exact: true }).fill('Budget reviewed');
    await save.click();
    await editor.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
    await editor.getByRole('button', { name: 'Close dialog', exact: true }).click();

    const qualification = details.getByLabel('Closure qualification', { exact: true });
    await qualification.and(details.locator('input[value="Budget reviewed"]')).waitFor();
    await details.getByLabel('Qualification confirmed', { exact: true }).check();
    await details.getByRole('button', { name: 'Save custom fields', exact: true }).click();
    await details.getByRole('status').filter({ hasText: 'Custom fields saved.' }).waitFor();
    await page.reload();
    await qualification.and(details.locator('input[value="Budget reviewed"]')).waitFor();
    assert.ok(await details.getByLabel('Qualification confirmed', { exact: true }).isChecked());
    const lost = (await readCrm()).deals.find(deal => deal.id === browserDeal.id);
    assert.equal(lost.stage, 'Lost');
    assert.equal(lost.lostReason, 'Fictional budget deferred');
    assert.equal(lost.owner, 'Fictional revised owner');
    check('lost-draft-survives-rejection-and-field-save', true);
    await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
    await checkStageBatch({ page, readCrm, stageBatch, check });
    if (namedPipelines) {
      const { first, firstDeal, second, secondDeal } = namedPipelines;
      await page.reload();
      await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
      const pipeline = page.getByRole('combobox', { name: 'Pipeline', exact: true });
      await pipeline.selectOption(first.id);
      const board = page.locator('.board');
      assert.deepEqual(await board.getByRole('heading', { level: 2 }).allTextContents(), first.stages.map(stage => stage.name));
      await board.getByRole('button', { name: firstDeal.name, exact: true }).waitFor();
      assert.equal(await board.getByRole('button', { name: secondDeal.name, exact: true }).count(), 0);
      await pipeline.selectOption(second.id);
      assert.deepEqual(await board.getByRole('heading', { level: 2 }).allTextContents(), second.stages.map(stage => stage.name));
      await board.getByRole('button', { name: secondDeal.name, exact: true }).waitFor();
      const stage = board.getByRole('combobox', { name: `Stage for ${secondDeal.name}`, exact: true });
      const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/crm');
      await stage.selectOption(second.stages[1].id);
      assert.equal((await saved).status(), 200);
      await page.reload();
      await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
      await pipeline.selectOption(second.id);
      assert.equal(await stage.inputValue(), second.stages[1].id);
      assert.equal((await readCrm()).deals.find(deal => deal.id === secondDeal.id).pipelineId, second.id);
      check('separate-pipeline-boards-and-stage-persistence', true);
    }
    await checkIntakeRecovery({ page, origin, company, person, user, readCrm });
    check('intake-correction-replay-and-booking', true);
    if (territoryFixture) {
      const record = new URL('/', origin);
      record.search = new URLSearchParams({
        workspace: territoryFixture.workspaceId, recordType: 'deal', recordId: String(territoryFixture.dealId),
      }).toString();
      await page.goto(record.href);
      const details = page.getByRole('dialog', { name: 'Record details', exact: true });
      await details.getByRole('heading', { name: territoryFixture.name, exact: true }).waitFor();
      const reason = details.getByText('Routing reason: ' + territoryFixture.routingReason, { exact: true });
      await reason.waitFor();
      await page.reload();
      await reason.waitFor();
      check('intake-routing-reason-after-reload', true);
      await page.goto(start.href);
    }
    if (teamFixture) {
      const record = new URL('/', origin);
      record.search = new URLSearchParams({
        workspace: teamFixture.workspaceId, recordType: 'deal', recordId: String(teamFixture.dealId),
      }).toString();
      await page.goto(record.href);
      const details = page.getByRole('dialog', { name: 'Record details', exact: true });
      const title = details.getByRole('heading', { name: teamFixture.name, exact: true });
      await title.waitFor();
      await page.reload();
      await title.waitFor();
      assert.equal(await details.getByRole('combobox', { name: 'Pipeline stage', exact: true }).isDisabled(), true);
      await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
      await page.getByRole('button', { name: 'Search ⌘ K', exact: true }).click();
      const search = page.getByRole('dialog', { name: 'Search workspace', exact: true });
      await search.getByRole('searchbox', { name: 'Search loaded records', exact: true }).fill(teamFixture.name);
      await search.getByRole('button').filter({ has: page.getByText(teamFixture.name, { exact: true }) }).click();
      await title.waitFor();
      assert.equal(await details.getByRole('combobox', { name: 'Pipeline stage', exact: true }).isDisabled(), true);
      await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
      await navigation.getByRole('button', { name: 'Deals', exact: true }).click();
      const stageDisabled = name => page.getByLabel('Stage for ' + name, { exact: true }).isDisabled();
      assert.equal(await stageDisabled(teamFixture.name), true);
      assert.equal(await stageDisabled(teamFixture.sharedName), false);
      await page.getByRole('combobox', { name: 'View', exact: true }).click();
      await page.getByRole('option', { name: 'Table', exact: true }).click();
      assert.equal(await stageDisabled(teamFixture.name), true);
      assert.equal(await stageDisabled(teamFixture.sharedName), false);
      const selectionDisabled = (name, id) => page.getByLabel(`Select ${name} (deal #${id})`, { exact: true }).isDisabled();
      assert.equal(await selectionDisabled(teamFixture.name, teamFixture.dealId), true);
      assert.equal(await selectionDisabled(teamFixture.sharedName, teamFixture.sharedId), false);
      check('admin-deal-scope-read-only', true);
      await page.goto(start.href);
    }
    await checkIntakeDraftSignOut({ page, origin, company, person, user });
    check('intake-draft-cleared-at-sign-out', true);
  });
}
