import { expect, test, type Page, type Route } from '@playwright/test';

import { taskPanel, USER_NAME } from './helpers.ts';
import {
  aiBudgets,
  api,
  at,
  createArea,
  createSpace,
  createTask,
  createListIn,
  escapeRegExp,
  listAt,
  numberAt,
  send,
  setSpacePolicy,
  signIn,
  textAt,
  token,
  workspaceOf,
} from './ai-and-search-kit.ts';

async function readTask(page: Page, ws: string, ref: string): Promise<unknown> {
  return api(page, 'GET', `/workspaces/${ws}/tasks/${ref}`);
}

async function listTasks(page: Page, ws: string, listId: string, query = ''): Promise<unknown> {
  return api(page, 'GET', `/workspaces/${ws}/lists/${listId}/tasks${query}`);
}

test('[e2e:ai-description-accepted-and-discarded] "Write with AI" shows the preview with what the Brain read, discarding changes nothing, and generating again and accepting saves the description with the next revision', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'description');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Write the notes ${tag}`, taskType: 'bug' });
  const child = await createTask(page, ws.id, { listId: area.listId, title: `Review text ${tag}`, parentTaskId: task.id });
  await createTask(page, ws.id, { listId: area.listId, title: `Publish ${tag}`, parentTaskId: task.id });
  await api(page, 'POST', `/workspaces/${ws.id}/tasks/${task.ref}/comments`, { bodyMd: 'Check with support' });
  const before = await readTask(page, ws.id, task.ref);
  const revision = numberAt(before, 'revision');
  const historySize = async (): Promise<number> => listAt(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${task.ref}/activity`), 'items').length;
  const historyBefore = await historySize();
  const budgetBefore = (await aiBudgets(page, ws.id))['fake'];
  const isDescriptionPost = (response: { request(): { method(): string }; url(): string }): boolean =>
    response.request().method() === 'POST' && /\/tasks\/[^/]+\/ai\/description$/.test(response.url());

  await page.goto(`/tasks/${task.ref}`);
  await expect(page.getByRole('heading', { name: task.title })).toBeVisible();
  const generated = page.waitForResponse(isDescriptionPost);
  await page.getByRole('button', { name: 'Write with AI' }).click();
  const response = await generated;
  expect(response.status()).toBe(200);
  const preview: unknown = await response.json();
  expect(textAt(preview, 'provider')).toBe('fake');
  expect(textAt(preview, 'model')).toBe('fake-chat');
  expect(textAt(preview, 'markdown')).toMatch(new RegExp(`^Write the notes ${tag}\\.`));
  expect(textAt(preview, 'markdown')).toContain(`- Review text ${tag}.`);
  expect(textAt(preview, 'markdown')).toContain(`- Publish ${tag}.`);
  expect(textAt(preview, 'markdown')).toContain('**Done when**');
  const basis = listAt(preview, 'basis');
  expect(basis.map((item) => textAt(item, 'kind')).sort()).toEqual(['comments', 'subtasks', 'title']);
  expect(at(basis.find((item) => textAt(item, 'kind') === 'subtasks'), 'count')).toBe(2);
  expect(at(basis.find((item) => textAt(item, 'kind') === 'comments'), 'count')).toBe(1);
  const card = page.getByRole('region', { name: 'Brain suggested this description' });
  await expect(card).toBeVisible();
  await expect(card.getByText(`Review text ${tag}.`)).toBeVisible();
  await expect(card.getByText('Done when')).toBeVisible();
  await expect(card.getByText('Based on the title, 2 subtasks, and 1 comment.')).toBeVisible();
  expect(textAt(await readTask(page, ws.id, task.ref), 'descriptionMd')).toBe('');
  expect(numberAt(await readTask(page, ws.id, task.ref), 'revision')).toBe(revision);

  await card.getByRole('button', { name: 'Discard' }).click();
  await expect(card).toBeHidden();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add a description in Markdown' })).toBeVisible();
  const reread = await readTask(page, ws.id, task.ref);
  expect(textAt(reread, 'descriptionMd')).toBe('');
  expect(numberAt(reread, 'revision')).toBe(revision);
  expect(await historySize()).toBe(historyBefore);

  await page.getByRole('button', { name: 'Write with AI' }).click();
  await expect(card).toBeVisible();
  const regenerated = page.waitForResponse(isDescriptionPost);
  await card.getByRole('button', { name: 'Regenerate' }).click();
  const again: unknown = await (await regenerated).json();
  expect(textAt(again, 'markdown')).toBe(textAt(preview, 'markdown'));
  await expect(card).toBeVisible();
  await expect(page.getByText("Brain didn't respond.")).toHaveCount(0);

  const patched = page.waitForResponse((reply) => reply.request().method() === 'PATCH' && /\/tasks\/[^/]+$/.test(reply.url()));
  await card.getByRole('button', { name: 'Use description' }).click();
  const saved = await patched;
  expect(saved.status()).toBe(200);
  expect(at(saved.request().postDataJSON(), 'expectedRevision')).toBe(revision);
  expect(numberAt(await saved.json(), 'revision')).toBe(revision + 1);
  await expect(card).toBeHidden();
  await expect(page.getByText(`Write the notes ${tag}.`, { exact: false }).first()).toBeVisible();
  expect(textAt(await readTask(page, ws.id, task.ref), 'descriptionMd')).toBe(textAt(preview, 'markdown'));

  const history = listAt(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${task.ref}/activity`), 'items');
  expect(history).toHaveLength(historyBefore + 1);
  const edit = history.find((item) => listAt(item, 'changes').some((change) => textAt(change, 'field') === 'descriptionMd'));
  expect(textAt(edit, 'actor', 'kind')).toBe('user');
  expect(textAt(edit, 'actor', 'name')).toBe(USER_NAME);

  await page.goto(`/tasks/${child.ref}`);
  await expect(page.getByRole('heading', { name: child.title })).toBeVisible();
  const childGenerated = page.waitForResponse(isDescriptionPost);
  await page.getByRole('button', { name: 'Write with AI' }).click();
  const childPreview: unknown = await (await childGenerated).json();
  expect(textAt(childPreview, 'markdown')).toContain(`Part of “${task.title}”.`);
  expect(listAt(childPreview, 'basis').map((item) => textAt(item, 'kind'))).toContain('parent');
  const childCard = page.getByRole('region', { name: 'Brain suggested this description' });
  await expect(childCard.getByText('Based on the title and the parent task.')).toBeVisible();
  await childCard.getByRole('button', { name: 'Discard' }).click();
  expect(textAt(await readTask(page, ws.id, child.ref), 'descriptionMd')).toBe('');

  const budgetAfter = (await aiBudgets(page, ws.id))['fake'];
  expect((budgetAfter?.calls ?? 0) - (budgetBefore?.calls ?? 0)).toBe(4);
  expect(budgetAfter?.inFlight).toBe(0);
});

test('[e2e:ai-subtasks-only-on-accept] "Suggest subtasks" creates nothing before accepting, accepting creates only the checked ones, repeating does not recreate, and closing the panel during generation and reopening shows the result', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'subtasks');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Fix the login ${tag}`, taskType: 'bug' });
  await createTask(page, ws.id, { listId: area.listId, title: 'Reproduce the error', parentTaskId: task.id });
  const subtasks = async (): Promise<string[]> => listAt(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${task.ref}/subtasks`), 'items').map((item) => textAt(item, 'title'));
  expect(await subtasks()).toEqual(['Reproduce the error']);
  const tasksBefore = listAt(await listTasks(page, ws.id, area.listId), 'items').length;

  const requests: string[] = [];
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const hold = async (route: Route): Promise<void> => {
    requests.push(route.request().url());
    await gate;
    await route.continue();
  };
  await page.route('**/api/workspaces/*/tasks/*/ai/subtasks', hold);

  await page.goto(`/lists/${area.listId}?task=${task.ref}`);
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await taskPanel(page).getByRole('button', { name: 'Suggest subtasks' }).click();
  await expect(taskPanel(page).getByRole('region', { name: 'Brain is thinking about subtasks…' })).toBeVisible();

  await page.getByRole('button', { name: 'Close panel' }).click();
  await expect(taskPanel(page)).toBeHidden();
  await page.getByRole('button', { name: task.title, exact: true }).click();
  await expect(taskPanel(page).getByRole('region', { name: 'Brain is thinking about subtasks…' })).toBeVisible();
  open();
  const card = taskPanel(page).getByRole('region', { name: 'Brain suggested 4 subtasks' });
  await expect(card).toBeVisible();
  await page.unroute('**/api/workspaces/*/tasks/*/ai/subtasks', hold);
  expect(requests).toHaveLength(1);
  await expect(card.getByText('Based on the title and the existing subtasks.')).toBeVisible();
  const [reproduce, findCause, fix, otherList] = [`Reproduce: Fix the login ${tag}`, 'Find the root cause', 'Fix and cover with a test', 'Check in another sample list'] as const;
  for (const title of [reproduce, findCause, fix, otherList]) await expect(card.getByRole('checkbox', { name: title })).toBeChecked();

  expect(await subtasks()).toEqual(['Reproduce the error']);
  expect(listAt(await listTasks(page, ws.id, area.listId), 'items')).toHaveLength(tasksBefore);

  await card.getByRole('checkbox', { name: 'Find the root cause' }).click();
  const created: string[] = [];
  page.on('response', (response) => {
    if (response.request().method() === 'POST' && response.url().endsWith(`/workspaces/${ws.id}/tasks`) && response.status() === 201) {
      created.push(textAt(response.request().postDataJSON(), 'parentTaskId'));
    }
  });
  await card.getByRole('button', { name: 'Create 3 subtasks' }).click();
  const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: '3 subtasks created' });
  await expect(toast).toBeVisible();
  await expect(card).toBeHidden();
  expect(created).toEqual([task.id, task.id, task.id]);
  expect((await subtasks()).sort()).toEqual(['Reproduce the error', reproduce, fix, otherList].sort());
  for (const title of ['Reproduce the error', reproduce, fix, otherList]) {
    await expect(taskPanel(page).getByText(title, { exact: true })).toBeVisible();
  }

  await taskPanel(page).getByRole('button', { name: 'Suggest subtasks' }).click();
  const second = taskPanel(page).getByRole('region', { name: 'Brain suggested 1 subtask' });
  await expect(second).toBeVisible();
  await expect(second.getByRole('checkbox', { name: 'Find the root cause' })).toBeChecked();
  expect(await subtasks()).toHaveLength(4);
});

test('[e2e:ai-filter-by-phrase] "Filter with AI" opens the builder with the filter assembled, "Apply" filters on the server and a nonsense sentence shows the "didn\'t understand" message', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'filter');
  const unowned = await createTask(page, ws.id, { listId: area.listId, title: `Urgent with no owner ${tag}`, priority: 'urgent' });
  await createTask(page, ws.id, { listId: area.listId, title: `Urgent with owner ${tag}`, priority: 'urgent', assigneeActorId: ws.actorId });
  await createTask(page, ws.id, { listId: area.listId, title: `Normal with no owner ${tag}`, priority: 'normal' });
  const titles = [`Urgent with no owner ${tag}`, `Urgent with owner ${tag}`, `Normal with no owner ${tag}`];

  await page.goto(`/lists/${area.listId}`);
  for (const title of titles) await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Advanced' })).toBeVisible();
  const trigger = page.getByRole('button', { name: 'Filter with AI' });
  await expect(trigger).toBeVisible();

  await trigger.click();
  await page.getByRole('button', { name: 'urgent tasks with no assignee' }).click();
  const generated = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/lists/${area.listId}/ai/filter`));
  await page.getByRole('button', { name: 'Generate filter' }).click();
  const response = await generated;
  expect(response.status()).toBe(200);
  const sent: unknown = response.request().postDataJSON();
  expect(textAt(sent, 'phrase')).toBe('urgent tasks with no assignee');
  expect(textAt(sent, 'today')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const filter = at(await response.json(), 'filter');
  expect(textAt(filter, 'combinator')).toBe('and');
  expect(listAt(filter, 'children').map((node) => textAt(node, 'field')).sort()).toEqual(['assignee', 'priority']);
  const card = page.getByRole('region', { name: 'Brain built this filter' });
  await expect(card).toBeVisible();
  await expect(card.getByText('Based on', { exact: false })).toContainText(/this list's fields/);
  await expect(card.getByText('Based on', { exact: false })).toContainText(/the people and agents/);
  for (const title of titles) await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();

  await card.getByRole('button', { name: 'Review in builder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Advanced filter' });
  await expect(dialog.getByText('Brain built this filter from "urgent tasks with no assignee". Review the conditions before applying.')).toBeVisible();

  const filtered = page.waitForResponse((reply) => reply.request().method() === 'GET' && reply.url().includes(`/lists/${area.listId}/tasks`) && reply.url().includes('filter='));
  await dialog.getByRole('button', { name: 'Apply' }).click();
  const list = await filtered;
  const url = new URL(list.url());
  expect(url.searchParams.get('filter')).not.toBeNull();
  expect(url.searchParams.has('today')).toBe(false);
  const body: unknown = await list.json();
  expect(listAt(body, 'items').map((item) => textAt(item, 'ref'))).toEqual([unowned.ref]);
  await expect(page.getByRole('button', { name: titles[0] ?? '', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: titles[1] ?? '', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: titles[2] ?? '', exact: true })).toBeHidden();

  await trigger.click();
  await page.getByLabel('Describe the filter in one sentence').fill('asdf qwer zxcv');
  const nonsense = page.waitForResponse((reply) => reply.request().method() === 'POST' && reply.url().endsWith(`/lists/${area.listId}/ai/filter`));
  await page.getByRole('button', { name: 'Generate filter' }).click();
  const empty = await nonsense;
  expect(empty.status()).toBe(200);
  expect(at(await empty.json(), 'filter')).toBeNull();
  const failure = page.getByRole('alert').filter({ hasText: "Brain didn't understand the filter." });
  await expect(failure.getByText('Brain didn\'t understand the filter. Mention priority, due date, assignee, type, or tag, such as "urgent with no assignee".')).toBeVisible();
  await expect(failure.getByRole('button', { name: 'Try again' })).toBeVisible();
  await failure.getByRole('button', { name: 'Discard' }).click();
  await expect(failure).toBeHidden();
  await expect(page.getByRole('button', { name: titles[0] ?? '', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: titles[1] ?? '', exact: true })).toBeHidden();
});

test('[e2e:ai-app-local-only-space] with a "Local only" space the description goes out through the local test provider and, once released, through the cloud one', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const spaceName = `Private space ${tag}`;
  const spaceId = await createSpace(page, ws.id, spaceName);
  const listId = await createListIn(page, ws.id, spaceId, `Private list ${tag}`);
  const task = await createTask(page, ws.id, { listId, title: `Private ${tag}` });
  const calls = async (): Promise<{ cloud: number; local: number; inFlight: number }> => {
    const budgets = await aiBudgets(page, ws.id);
    return { cloud: budgets['fake']?.calls ?? 0, local: budgets['fake_local']?.calls ?? 0, inFlight: (budgets['fake']?.inFlight ?? 0) + (budgets['fake_local']?.inFlight ?? 0) };
  };
  const writeDescription = async (): Promise<{ provider: string; model: string }> => {
    await page.goto(`/tasks/${task.ref}`);
    const generated = page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/ai\/description$/.test(response.url()));
    await page.getByRole('button', { name: 'Write with AI' }).click();
    const response = await generated;
    expect(response.status()).toBe(200);
    const body: unknown = await response.json();
    await expect(page.getByRole('region', { name: 'Brain suggested this description' })).toBeVisible();
    return { provider: textAt(body, 'provider'), model: textAt(body, 'model') };
  };

  try {
    const start = await calls();
    await page.goto('/settings/ai');
    const toggle = page.getByRole('switch', { name: new RegExp(`Local only\\s*·\\s*${escapeRegExp(spaceName)}`) });
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith(`/spaces/${spaceId}/ai-policy`));
    await toggle.click();
    expect((await saved).status()).toBe(200);
    await expect(toggle).toBeChecked();
    expect(await calls()).toEqual(start);

    expect(await writeDescription()).toEqual({ provider: 'fake_local', model: 'fake-local-chat' });
    const afterLocal = await calls();
    expect(afterLocal).toEqual({ cloud: start.cloud, local: start.local + 1, inFlight: 0 });
    await page.goto('/settings/ai');
    const providers = page.locator('[data-slot="ai-provider"]');
    const word = (count: number): string => (count === 1 ? '1 call' : `${String(count)} calls`);
    await expect(providers.nth(1).getByText(new RegExp(` today · ${word(afterLocal.local)} · resets at midnight`))).toBeVisible();
    await expect(providers.nth(0).getByText(new RegExp(` today · ${word(afterLocal.cloud)} · resets at midnight`))).toBeVisible();

    await toggle.click();
    await page.getByRole('alertdialog', { name: `Allow cloud in space ${spaceName}?` }).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(toggle).not.toBeChecked();
    expect(await writeDescription()).toEqual({ provider: 'fake', model: 'fake-chat' });
    expect(await calls()).toEqual({ cloud: afterLocal.cloud + 1, local: afterLocal.local, inFlight: 0 });
  } finally {
    await setSpacePolicy(page, ws.id, spaceId, 'allowed');
  }
  const last = await send(page, 'GET', `/workspaces/${ws.id}/ai/policies`);
  expect(listAt(last.body, 'spaces').find((space) => textAt(space, 'spaceId') === spaceId)).toMatchObject({ aiPolicy: 'allowed' });
});
