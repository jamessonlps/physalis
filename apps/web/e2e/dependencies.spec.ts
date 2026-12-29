import { expect, test, type Locator, type Page } from '@playwright/test';

import { signIn, statusRegion, taskPanel, uniqueName } from './helpers.ts';
import {
  call,
  createListApi,
  createTaskApi,
  getResponse,
  linkTasksApi,
  listAt,
  openApi,
  openTaskPanel,
  postResponse,
  readTask,
  requestBody,
  restoreTasksApi,
  send,
  taskRow,
  textAt,
  toastWith,
  type Api,
  type ApiList,
  type ApiTask,
} from './organize-api.ts';

function group(panel: Locator, label: string): Locator {
  return panel.getByRole('region', { name: label });
}

async function addLink(page: Page, relation: 'Blocked by' | 'Blocks' | 'Related to', search: string, other: ApiTask): Promise<void> {
  await taskPanel(page).getByRole('button', { name: 'Add link' }).click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search by title or ref') });
  await picker.getByRole('radio', { name: relation }).click();
  const found = getResponse(page, '/link-candidates', { q: search });
  await picker.getByPlaceholder('Search by title or ref').fill(search);
  expect((await found).status()).toBe(200);
  await picker.getByRole('option').filter({ hasText: other.title }).click();
}

function activityLine(panel: Locator, action: string, ref: string): Locator {
  return panel.locator('li').filter({ hasText: action }).filter({ hasText: ref });
}

async function openActivity(page: Page, list: ApiList, task: ApiTask): Promise<Locator> {
  const panel = await openTaskPanel(page, list.id, task);
  await panel.getByRole('tab', { name: 'Activity' }).click();
  return panel;
}

test('[e2e:dependencies] links the three relations through the picker, shows blocking, reloads, refuses the cycle, removes and leaves the activity on both ends', async ({ page }) => {
  const run = uniqueName('dep');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const paint = await createTaskApi(api, list.id, `Paint ${run}`);
  const buy = await createTaskApi(api, list.id, `Buy paint ${run}`);
  const sand = await createTaskApi(api, list.id, `Sand ${run}`);
  const measure = await createTaskApi(api, list.id, `Measure ${run}`);
  const revisions = async (): Promise<number[]> => Promise.all([paint, buy, sand, measure].map(async (task) => (await readTask(api, task.id)).revision));
  const revisionsBefore = await revisions();

  await page.goto(`/tasks/${paint.ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: paint.title, level: 2 })).toBeVisible();
  await expect(panel.getByText('No links yet. Add what blocks this task, what it blocks, or what relates to it.')).toBeVisible();

  const relations = [
    { label: 'Blocked by', relation: 'blocked_by', search: 'Buy paint', other: buy, heading: 'Blocked by, 1 task' },
    { label: 'Blocks', relation: 'blocks', search: 'Sand', other: sand, heading: 'Blocks, 1 task' },
    { label: 'Related to', relation: 'related', search: 'Measure', other: measure, heading: 'Related to, 1 task' },
  ] as const;
  for (const item of relations) {
    const created = postResponse(page, '/links');
    await addLink(page, item.label, `${item.search} ${run}`, item.other);
    const response = await created;
    expect(response.status()).toBe(201);
    expect(requestBody(response)).toEqual({ relation: item.relation, otherTaskId: item.other.id });
    await expect(toastWith(page, 'Link created', item.other.ref)).toBeVisible();
    await expect(group(panel, item.heading)).toContainText(item.other.title);
  }
  await expect(panel.getByText('This task is blocked')).toBeVisible();
  await expect(panel.getByText(`Waiting on ${buy.ref}.`)).toBeVisible();

  await page.reload();
  await expect(group(taskPanel(page), 'Blocked by, 1 task')).toContainText(buy.title);
  await expect(group(taskPanel(page), 'Blocks, 1 task')).toContainText(sand.title);
  await expect(group(taskPanel(page), 'Related to, 1 task')).toContainText(measure.title);
  await expect(taskPanel(page).getByText('This task is blocked')).toBeVisible();
  await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('link', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.id}\\?task=${paint.ref}$`));
  await expect(taskRow(page, paint.title).getByTitle('Blocked by 1 open task')).toBeVisible();
  await expect(taskRow(page, buy.title).getByTitle('Blocked by 1 open task')).toHaveCount(0);

  await openTaskPanel(page, list.id, sand);
  const refused = postResponse(page, '/links');
  await addLink(page, 'Blocks', `Buy paint ${run}`, buy);
  const refusedResponse = await refused;
  expect(refusedResponse.status()).toBe(422);
  expect(JSON.stringify(await refusedResponse.json())).toContain('would_cycle');
  await expect(toastWith(page, "That link wasn't created")).toBeVisible();
  await expect(toastWith(page, 'It would create a cycle: a task would end up waiting on itself.')).toBeVisible();
  await expect(group(taskPanel(page), 'Blocked by, 1 task')).toContainText(paint.title);
  await expect(taskPanel(page).getByRole('region', { name: /^Blocks,/ })).toHaveCount(0);

  await openTaskPanel(page, list.id, paint);
  const removed = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/links/'));
  await taskPanel(page).getByRole('button', { name: `Remove the link to ${sand.ref}` }).click();
  expect((await removed).status()).toBe(200);
  await expect(toastWith(page, 'Link removed')).toBeVisible();
  await expect(taskPanel(page).getByRole('region', { name: /^Blocks,/ })).toHaveCount(0);

  const paintPanel = await openActivity(page, list, paint);
  await expect(activityLine(paintPanel, 'now waits on', buy.ref)).toBeVisible();
  await expect(activityLine(paintPanel, 'now blocks', sand.ref)).toBeVisible();
  await expect(activityLine(paintPanel, 'linked to', measure.ref)).toBeVisible();
  await expect(activityLine(paintPanel, 'removed the link to', sand.ref)).toBeVisible();
  const buyPanel = await openActivity(page, list, buy);
  await expect(activityLine(buyPanel, 'now blocks', paint.ref)).toBeVisible();
  const sandPanel = await openActivity(page, list, sand);
  await expect(activityLine(sandPanel, 'now waits on', paint.ref)).toBeVisible();
  await expect(activityLine(sandPanel, 'removed the link to', paint.ref)).toBeVisible();
  expect(await revisions()).toEqual(revisionsBefore);
});

async function blockingList(api: Api, run: string): Promise<{ list: ApiList; base: ApiTask; wall: ApiTask; floor: ApiTask }> {
  const list = await createListApi(api, `List ${run}`);
  const base = await createTaskApi(api, list.id, `Base ${run}`);
  const wall = await createTaskApi(api, list.id, `Wall ${run}`);
  const floor = await createTaskApi(api, list.id, `Piso ${run}`);
  await linkTasksApi(api, base.id, 'blocks', wall.id);
  await linkTasksApi(api, base.id, 'blocks', floor.id);
  return { list, base, wall, floor };
}

async function reopen(api: Api, list: ApiList, base: ApiTask): Promise<void> {
  const current = await readTask(api, base.id);
  await call(api, 'PATCH', `/tasks/${base.id}`, { taskId: base.id, expectedRevision: current.revision, changes: { statusId: list.statuses.todo } });
}

async function clickLikeAPerson(page: Page, button: Locator): Promise<void> {
  const box = await button.boundingBox();
  if (box === null) throw new Error('the button is not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await button.click();
}

async function drag(page: Page, source: Locator, target: Locator): Promise<void> {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (from === null || to === null) throw new Error('the card or the drag target is not visible');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
  await page.mouse.up();
}

test('[e2e:close-with-blocker] closing a task that blocks others opens the dialog, in the panel, in the List and on the Board', async ({ page }) => {
  const run = uniqueName('close');
  await signIn(page);
  const api = await openApi(page);
  const { list, base, wall, floor } = await blockingList(api, run);
  const dialog = page.getByRole('alertdialog', { name: `Close ${base.ref}?` });
  const message = `${base.ref} blocks 2 open tasks. Closing it lets those tasks move on. Nothing else changes.`;
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' || request.url().endsWith('/reorder')) writes.push(request.url());
  });
  const statusOf = async (task: ApiTask): Promise<string> => (await readTask(api, task.id)).statusId;

  const expectUnblocked = async (): Promise<void> => {
    await expect.poll(() => statusOf(base)).toBe(list.statuses.done);
    for (const task of [wall, floor]) {
      const detail = await call(api, 'GET', `/tasks/${task.id}/links`);
      expect(listAt(detail, 'items')).toHaveLength(1);
    }
  };

  await openTaskPanel(page, list.id, base);
  const statusButton = taskPanel(page).locator('dt', { hasText: 'Status' }).locator('xpath=following-sibling::dd').getByRole('button').first();
  await statusButton.click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(message);
  await dialog.getByRole('button', { name: 'Keep open' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await statusOf(base)).toBe(list.statuses.todo);
  await statusButton.click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await dialog.getByRole('button', { name: 'Close task' }).click();
  await expectUnblocked();
  await openTaskPanel(page, list.id, wall);
  await expect(taskPanel(page).getByText('This task is blocked')).toHaveCount(0);
  await expect(group(taskPanel(page), 'Blocked by, 1 task')).toContainText(base.title);

  await reopen(api, list, base);
  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, wall.title).getByTitle('Blocked by 1 open task')).toBeVisible();
  writes.length = 0;
  await taskRow(page, base.title).getByRole('button', { name: /^Status: / }).click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(dialog).toContainText(message);
  await dialog.getByRole('button', { name: 'Keep open' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await statusOf(base)).toBe(list.statuses.todo);
  await taskRow(page, base.title).getByRole('button', { name: /^Status: / }).click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await dialog.getByRole('button', { name: 'Close task' }).click();
  await expectUnblocked();
  for (const task of [wall, floor]) await expect(taskRow(page, task.title).getByTitle('Blocked by 1 open task')).toHaveCount(0);

  await reopen(api, list, base);
  await page.goto(`/lists/${list.id}/board`);
  const card = statusRegion(page, 'To do').getByRole('button', { name: new RegExp(`: ${base.title}$`) });
  await expect(card).toBeVisible();
  writes.length = 0;
  await drag(page, card, statusRegion(page, 'Done'));
  await expect(dialog).toContainText(message);
  await clickLikeAPerson(page, dialog.getByRole('button', { name: 'Keep open' }));
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await statusOf(base)).toBe(list.statuses.todo);
  await drag(page, statusRegion(page, 'To do').getByRole('button', { name: new RegExp(`: ${base.title}$`) }), statusRegion(page, 'Done'));
  await clickLikeAPerson(page, dialog.getByRole('button', { name: 'Close task' }));
  await expectUnblocked();
  for (const task of [wall, floor]) await expect(statusRegion(page, 'To do').getByRole('button', { name: new RegExp(`: ${task.title}$`) }).getByTitle('Blocked by 1 open task')).toHaveCount(0);
});

test('[e2e:archived-link-hidden] archiving the other end hides the link and removes the blocking; restoring it brings it back', async ({ page }) => {
  const run = uniqueName('ligarq');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const paint = await createTaskApi(api, list.id, `Paint ${run}`);
  const buy = await createTaskApi(api, list.id, `Buy paint ${run}`);
  await linkTasksApi(api, paint.id, 'blocked_by', buy.id);
  const linksOf = async (): Promise<unknown[]> => listAt(await call(api, 'GET', `/tasks/${paint.ref}/links`), 'items');

  const panel = await openTaskPanel(page, list.id, paint);
  await expect(group(panel, 'Blocked by, 1 task')).toContainText(buy.title);
  await expect(panel.getByText('This task is blocked')).toBeVisible();

  await openTaskPanel(page, list.id, buy);
  const archive = postResponse(page, '/tasks/archive');
  await taskPanel(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  expect((await archive).status()).toBe(200);
  await expect(toastWith(page, `${buy.ref} archived`)).toBeVisible();

  const reopened = await openTaskPanel(page, list.id, paint);
  await expect(reopened.getByText('No links yet. Add what blocks this task, what it blocks, or what relates to it.')).toBeVisible();
  await expect(reopened.getByText('This task is blocked')).toHaveCount(0);
  expect(await linksOf()).toEqual([]);
  await expect(taskRow(page, paint.title).getByTitle('Blocked by 1 open task')).toHaveCount(0);
  const candidates = await call(api, 'GET', `/tasks/${paint.ref}/link-candidates?q=${encodeURIComponent(buy.title)}`);
  expect(listAt(candidates, 'items')).toEqual([]);
  await reopened.getByRole('button', { name: 'Add link' }).click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search by title or ref') });
  const searched = getResponse(page, '/link-candidates', { q: buy.title });
  await picker.getByPlaceholder('Search by title or ref').fill(buy.title);
  expect((await searched).status()).toBe(200);
  await expect(picker.getByText('No task with that title or ref.')).toBeVisible();
  await page.keyboard.press('Escape');

  await restoreTasksApi(api, [buy.id]);
  const back = await openTaskPanel(page, list.id, paint);
  await expect(group(back, 'Blocked by, 1 task')).toContainText(buy.title);
  await expect(back.getByText('This task is blocked')).toBeVisible();
  expect(await linksOf()).toHaveLength(1);
  const again = await send(api, 'GET', `/tasks/${paint.ref}/link-candidates?q=${encodeURIComponent(buy.title)}`);
  expect(textAt(again.body, 'items', 0, 'ref')).toBe(buy.ref);
});
