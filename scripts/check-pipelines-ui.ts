import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { fixtureToken } from './support/auth-fixture';
import type { Pipeline } from '../shared/pipelines';

const origin = new URL(process.env.NEANDER_TEMPLATE_UI_ORIGIN ?? 'http://127.0.0.1:8080');
assert(origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname));
assert(process.env.DATABASE_URL && process.env.DATABASE_URL === process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL);

async function main() {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin.origin, viewport: { width: 1280, height: 900 } });
    const request = async (path: string, method = 'GET', data?: object, workspace = '', status = 200) => {
      const response = await context.request.fetch(path, { method, data, headers: { origin: origin.origin, 'x-workspace-id': workspace } });
      assert.equal(response.status(), status, `${method} ${path}`);
      return response.json();
    };
    const email = `pipeline-${randomUUID()}@example.test`;
    await request('/api/auth', 'POST', { action: 'session', idToken: await fixtureToken(email, randomUUID(), true) });
    const { workspace } = await request('/api/auth', 'POST', { action: 'createWorkspace', name: 'Fictional delivery pipelines' }, '', 201);
    const { user } = await request('/api/auth');
    const crm = (method = 'GET', data?: object, status = 200) => request('/api/crm', method, data, workspace.id, status);
    const company = await crm('POST', { type: 'company', name: 'Fictional delivery company' }, 201);
    const person = await crm('POST', { type: 'person', name: 'Fictional delivery contact', companyId: company.id }, 201);

    const page = await context.newPage();
    await page.goto('/?workspace=' + workspace.id);
    const nav = () => page.getByRole('navigation', { name: 'Workspace', exact: true }).getByRole('button', { name: 'Deals', exact: true }).click();
    await nav();

    async function configure(name: string, initial: string, milestone: string): Promise<Pipeline> {
      await page.getByRole('button', { name: 'Manage pipelines' }).click();
      const dialog = page.getByRole('dialog', { name: 'Manage pipelines' });
      await dialog.getByLabel('Pipeline to edit').selectOption('');
      await dialog.getByLabel('Pipeline name').fill(name);
      await dialog.getByLabel('Stage 1 name').fill(initial);
      await dialog.getByRole('button', { name: 'Add open stage' }).click();
      await dialog.getByLabel('Stage 4 name').fill(milestone);
      await dialog.getByRole('button', { name: 'Move up stage 4' }).click();
      await dialog.getByRole('button', { name: 'Move up stage 3' }).click();
      await dialog.getByRole('button', { name: 'Save pipeline', exact: true }).click();
      await dialog.getByRole('status').filter({ hasText: 'Pipeline saved.' }).waitFor();
      await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
      const pipeline = (await crm()).pipelines.find((row: Pipeline) => row.name === name) as Pipeline;
      assert.deepEqual(pipeline.stages.map(stage => stage.name), [initial, milestone, 'Won', 'Lost']);
      return pipeline;
    }
    const service = await configure('Home service', 'Visit scheduled', 'Work reviewed');
    const carrier = await configure('Carrier onboarding', 'Documents collected', 'Dispatch approved');
    const createDeal = (name: string, pipeline: Pipeline) => crm('POST', {
      type: 'deal', name, companyId: company.id, personId: person.id,
      pipelineId: pipeline.id, stage: pipeline.stages[0].id, owner: 'Fictional owner', valueCents: 1000,
    }, 201);
    const job = await createDeal('Fictional service job', service);
    const signup = await createDeal('Fictional carrier signup', carrier);
    const milestone = service.stages[1];
    const title = 'Confirm fictional service';
    await request('/api/followups', 'POST', { name: title, title, stage: milestone.id,
      assigneeId: user.id, offsetDays: 1, timeZone: 'UTC', enabled: true }, workspace.id);
    const before = await crm();
    await crm('PATCH', { type: 'deal', id: job.id, version: job.version, stage: carrier.stages[1].id }, 400);
    assert.deepEqual(await crm(), before);
    const history = () => request('/api/deals/history?dealId=' + job.id, 'GET', undefined, workspace.id);
    assert.equal((await history()).events.length, 1);

    await page.reload();
    await nav();
    const picker = page.getByRole('combobox', { name: 'Pipeline', exact: true });
    await picker.selectOption(service.id);
    const board = page.locator('.board');
    await board.getByRole('button', { name: job.name, exact: true }).waitFor();
    assert.equal(await board.getByRole('button', { name: signup.name, exact: true }).count(), 0);
    assert.deepEqual(await board.getByRole('heading', { level: 2 }).allTextContents(), service.stages.map(stage => stage.name));
    const move = board.getByRole('combobox', { name: 'Stage for ' + job.name, exact: true });
    await move.selectOption(milestone.id);
    await page.getByRole('status').filter({ hasText: 'Stage updated.' }).first().waitFor();
    await page.reload();
    await nav();
    await picker.selectOption(service.id);
    assert.equal(await move.inputValue(), milestone.id);
    const after = await crm();
    assert.equal(after.tasks.filter((task: { targetId: number; title: string }) => task.targetId === job.id && task.title === title).length, 1);
    await picker.selectOption(carrier.id);
    await board.getByRole('button', { name: signup.name, exact: true }).waitFor();
    assert.equal(await board.getByRole('button', { name: job.name, exact: true }).count(), 0);
    await request('/api/pipelines', 'POST', { ...service, stages: service.stages.filter(stage => stage.id !== milestone.id) }, workspace.id, 409);
    const { pipeline: renamed } = await request('/api/pipelines', 'POST', { ...service, stages: service.stages.map(stage => stage.id === milestone.id
      ? { ...stage, name: 'Work checked' } : stage) }, workspace.id);
    assert.equal((await history()).events.at(-1).toLabel, 'Home service · Work reviewed');
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 375) {
        const search = page.getByRole('searchbox', { name: 'Search deals' });
        await search.focus();
        await page.keyboard.press('Tab');
        const target = board.getByRole('button', { name: signup.name, exact: true });
        assert.equal(await target.evaluate(element => {
          const card = element.closest('.dealcard')!.getBoundingClientRect();
          const frame = element.closest('.board')!.getBoundingClientRect();
          return document.activeElement === element && card.left >= frame.left && card.right <= frame.right;
        }), true, 'Tab reveals the focused deal in the phone board');
      }
      const trigger = page.getByRole('button', { name: 'Manage pipelines' });
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: 'Manage pipelines' }).waitFor();
      const axe = await new AxeBuilder({ page }).include('dialog[open]').withTags(['wcag2a', 'wcag2aa', 'wcag21a']).analyze();
      assert.deepEqual(axe.violations.map(item => item.id), [], 'Pipeline settings accessibility at ' + width);
      await page.keyboard.press('Escape');
      await page.getByRole('dialog', { name: 'Manage pipelines' }).waitFor({ state: 'hidden' });
      assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
    }
    const { list } = await request('/api/lists', 'POST', {
      action: 'create', name: 'Fictional saved pipeline filter', objectType: 'deal', visibility: 'shared',
    }, workspace.id, 201);
    await request('/api/lists', 'POST', { action: 'addEntry', listId: list.id, recordId: job.id }, workspace.id, 201);
    const { views } = await request('/api/lists?listId=' + list.id, 'GET', undefined, workspace.id);
    const view = views.find((row: { kind: string }) => row.kind === 'table');
    const abandonedStage = service.stages[0].id;
    await request('/api/lists', 'POST', { action: 'saveView', listId: list.id, viewId: view.id, version: view.version,
      config: { ...view.config, version: 2, filters: [{ field: 'canonicalStage', operator: 'neq', value: abandonedStage }] },
    }, workspace.id);
    await request('/api/pipelines', 'POST', {
      ...renamed, stages: renamed.stages.filter((stage: { id: string }) => stage.id !== abandonedStage),
    }, workspace.id, 409);
    const listed = await request('/api/lists?listId=' + list.id, 'GET', undefined, workspace.id);
    assert.equal(listed.viewResults[view.id].entryIds.length, 1);

    const source = await createDeal('Fictional source for merge', service);
    const survivor = await createDeal('Fictional survivor for merge', carrier);
    const merge = (data: object) => request('/api/records/lifecycle', 'POST', {
      type: 'deal', sourceId: source.id, targetId: survivor.id, ...data,
    }, workspace.id);
    const preview = await merge({ action: 'previewMerge' });
    assert.deepEqual(preview.preservedPipeline, { name: carrier.name, stage: carrier.stages[0].name });
    assert.equal(preview.conflicts.some((item: { key: string }) => item.key === 'stage'), false);
    await merge({ action: 'merge', snapshot: preview.snapshot,
      resolutions: Object.fromEntries(preview.conflicts.map((item: { key: string }) => [item.key, 'target'])),
    });
    const readDeal = (id: number) => crm().then(data => data.deals.find((row: { id: number }) => row.id === id));
    assert.equal((await readDeal(survivor.id)).stage, carrier.stages[0].id);

    const open = await readDeal(job.id);
    const serviceWon = service.stages.find(stage => stage.outcome === 'won')!;
    const carrierWon = carrier.stages.find(stage => stage.outcome === 'won')!;
    const won = await crm('PATCH', { type: 'deal', id: job.id, version: open.version, stage: serviceWon.id });
    const movedWon = await crm('PATCH', { type: 'deal', id: job.id, version: won.version,
      pipelineId: carrier.id, stage: carrierWon.id,
    });
    assert.equal(movedWon.wonClosedAt, won.wonClosedAt);
    console.log('Named pipelines: configuration, follow-up, history, stage retirement, merge survivor, saved filter, original won date and keyboard passed.');
  } finally {
    await browser.close();
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
