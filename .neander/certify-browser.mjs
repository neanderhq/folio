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
  await openIntake();
  await dialog.getByRole('button', { name: 'Create intake', exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  console.log('Intake recovery passed: committed response dropped, dialog reopened, original submission replayed after reload, one reminder in My tasks, retry cleared after confirmation.');
}
