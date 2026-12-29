import { expect, test, type Locator, type Page } from '@playwright/test';

import { signIn, taskPanel, uniqueName } from './helpers.ts';
import {
  call,
  chooseDestination,
  createListApi,
  createTaskApi,
  listAt,
  openApi,
  openTaskPanel,
  postResponse,
  readTask,
  taskRow,
  textAt,
  toastButton,
  updateTaskApi,
  visibleText,
  type ApiTask,
} from './organize-api.ts';

function bulkBar(page: Page): Locator {
  return page.getByRole('toolbar', { name: 'Bulk actions' });
}

async function selectTasks(page: Page, tasks: readonly ApiTask[]): Promise<void> {
  for (const task of tasks) await page.getByRole('checkbox', { name: `Select ${task.ref}` }).check({ force: true });
  await expect(bulkBar(page).getByText(`${String(tasks.length)} selected`)).toBeVisible();
}

type Box = { x: number; y: number; width: number; height: number };

async function settledBox(page: Page, locator: Locator): Promise<Box> {
  let last = '';
  let streak = 0;
  let stable: Box | undefined;
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      if (box === null) return false;
      const key = [box.x, box.y, box.width, box.height].join(',');
      streak = key === last ? streak + 1 : 0;
      last = key;
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }));
      if (streak >= 3) stable = box;
      return streak >= 3;
    })
    .toBe(true);
  if (stable === undefined) throw new Error('the element is not visible');
  return stable;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function priorityOf(page: Page, task: ApiTask): Locator {
  return taskRow(page, task.title).getByRole('button', { name: /^Priority: / });
}

async function listWithTasks(page: Page, run: string, count: number) {
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const tasks: ApiTask[] = [];
  for (let index = 1; index <= count; index += 1) tasks.push(await createTaskApi(api, list.id, `Task ${String(index)} ${run}`));
  await page.goto(`/lists/${list.id}`);
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();
  return { api, list, tasks };
}

test('[e2e:batch-with-undo] changes the priority of three tasks through the bulk bar and undoes it; move and archive from the same bar', async ({ page }) => {
  const run = uniqueName('batch');
  await signIn(page);
  const { api, list, tasks } = await listWithTasks(page, run, 3);
  const destination = await createListApi(api, `Destination ${run}`);
  for (const task of tasks) await expect(priorityOf(page, task)).toHaveAccessibleName('Priority: No priority');

  await selectTasks(page, tasks);
  const bulk = postResponse(page, '/tasks/bulk');
  await bulkBar(page).getByRole('button', { name: 'Priority' }).click();
  await page.getByRole('menuitem', { name: 'High' }).click();
  const changed = await bulk;
  expect(changed.status()).toBe(200);
  expect(listAt(await changed.json(), 'changed')).toHaveLength(3);
  await expect(page.getByText('3 tasks changed', { exact: true })).toBeVisible();
  for (const task of tasks) await expect(priorityOf(page, task)).toHaveAccessibleName('Priority: High');

  const undo = postResponse(page, '/tasks/bulk/undo');
  await toastButton(page, 'Undo').click();
  const undone = await undo;
  expect(undone.status()).toBe(200);
  const items = listAt(await undone.json(), 'items');
  expect(items).toHaveLength(3);
  for (const item of items) expect(textAt(item, 'effect')).toBe('restored');
  await expect(page.getByText('3 tasks went back to how they were', { exact: true })).toBeVisible();
  for (const task of tasks) await expect(priorityOf(page, task)).toHaveAccessibleName('Priority: No priority');

  await selectTasks(page, tasks);
  await bulkBar(page).getByRole('button', { name: 'Move' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move 3 tasks' });
  await expect(dialog).toBeVisible();
  await chooseDestination(page, destination.name);
  const move = postResponse(page, '/tasks/move');
  await dialog.getByRole('button', { name: 'Move tasks' }).click();
  expect((await move).status()).toBe(200);
  await expect(page.getByText(`3 tasks moved to ${destination.name}`, { exact: true })).toBeVisible();
  for (const task of tasks) expect((await readTask(api, task.id)).listId).toBe(destination.id);
  const undoMove = postResponse(page, '/tasks/move/undo');
  await toastButton(page, 'Undo').click();
  expect((await undoMove).status()).toBe(200);
  for (const task of tasks) await expect(taskRow(page, task.title)).toBeVisible();
  for (const task of tasks) expect((await readTask(api, task.id)).listId).toBe(list.id);

  await selectTasks(page, tasks);
  const archive = postResponse(page, '/tasks/archive');
  await bulkBar(page).getByRole('button', { name: 'Archive' }).click();
  expect((await archive).status()).toBe(200);
  await expect(page.getByText('3 tasks archived', { exact: true })).toBeVisible();
  for (const task of tasks) {
    await expect(taskRow(page, task.title)).toHaveCount(0);
    expect((await readTask(api, task.id)).archivedAt).not.toBeNull();
  }
});

test('[e2e:batch-partial-refusal] the task changed through another path is left out of the bulk change, with the notice sentence', async ({ page }) => {
  const run = uniqueName('batchrec');
  await page.route('**/api/events', () => undefined);
  await signIn(page);
  const { api, tasks } = await listWithTasks(page, run, 3);
  const [changedBefore, other1, other2] = tasks;
  if (changedBefore === undefined || other1 === undefined || other2 === undefined) throw new Error('task missing');
  await selectTasks(page, tasks);

  await updateTaskApi(api, changedBefore.id, changedBefore.revision, { estimateMinutes: 30 });

  const bulk = postResponse(page, '/tasks/bulk');
  await bulkBar(page).getByRole('button', { name: 'Priority' }).click();
  await page.getByRole('menuitem', { name: 'Urgent' }).click();
  const response = await bulk;
  expect(response.status()).toBe(200);
  const body: unknown = await response.json();
  expect(listAt(body, 'changed')).toHaveLength(2);
  expect(listAt(body, 'skipped')).toEqual([{ id: changedBefore.id, ref: changedBefore.ref, reason: 'conflict' }]);
  await expect(page.getByText('2 tasks changed', { exact: true })).toBeVisible();
  await expect(page.getByText(`${changedBefore.ref} changed while you were selecting and was left out.`, { exact: true })).toBeVisible();
  await expect(priorityOf(page, other1)).toHaveAccessibleName('Priority: Urgent');
  await expect(priorityOf(page, other2)).toHaveAccessibleName('Priority: Urgent');
  await expect(priorityOf(page, changedBefore)).toHaveAccessibleName('Priority: No priority');
  const kept = await call(api, 'GET', `/tasks/${changedBefore.id}`);
  expect(kept).toMatchObject({ priority: null, estimateMinutes: 30 });
});

test('[e2e:batch-close-recurring] closing two recurring tasks through the bar creates the next occurrences, and "Undo" keeps them', async ({ page }) => {
  const run = uniqueName('batchend');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const first = await createTaskApi(api, list.id, `Daily one ${run}`, { dueDate: '2030-05-10' });
  const second = await createTaskApi(api, list.id, `Daily two ${run}`, { dueDate: '2030-05-20' });
  for (const task of [first, second]) await call(api, 'PUT', `/tasks/${task.id}/recurrence`, { recurrence: { rule: { kind: 'daily' }, from: 'due' } });
  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, first.title)).toBeVisible();

  await selectTasks(page, [first, second]);
  const bulk = postResponse(page, '/tasks/bulk');
  await bulkBar(page).getByRole('button', { name: 'Status' }).click();
  await page.getByRole('option', { name: 'Done' }).click();
  const closed = await bulk;
  expect(closed.status()).toBe(200);
  const spawned = listAt(await closed.json(), 'changed').map((item) => textAt(item, 'spawnedRef'));
  expect(spawned).toHaveLength(2);
  await expect(page.getByText('2 tasks changed', { exact: true })).toBeVisible();
  await expect(page.getByText('2 next occurrences created.', { exact: true })).toBeVisible();
  await expect(taskRow(page, first.title)).toHaveCount(1);
  await expect(taskRow(page, second.title)).toHaveCount(1);
  const open = async (): Promise<Map<string, string>> => {
    const page100 = await call(api, 'GET', `/lists/${list.id}/tasks?limit=100`);
    return new Map(listAt(page100, 'items').map((item) => [textAt(item, 'title'), textAt(item, 'dueDate')]));
  };
  const afterClose = await open();
  expect(afterClose.get(first.title)).toBe('2030-05-11');
  expect(afterClose.get(second.title)).toBe('2030-05-21');
  expect(afterClose.size).toBe(2);

  const undo = postResponse(page, '/tasks/bulk/undo');
  await toastButton(page, 'Undo').click();
  const undone = await undo;
  expect(undone.status()).toBe(200);
  const items = listAt(await undone.json(), 'items');
  expect(items.map((item) => textAt(item, 'effect'))).toEqual(['restored', 'restored']);
  expect(items.map((item) => textAt(item, 'keptOccurrence')).sort()).toEqual([...spawned].sort());
  await expect(page.getByText('2 tasks went back to how they were', { exact: true })).toBeVisible();
  await expect(page.getByText('The next occurrences created on closing stay as they are.', { exact: true })).toBeVisible();
  await expect(taskRow(page, first.title)).toHaveCount(2);
  await expect(taskRow(page, second.title)).toHaveCount(2);
  for (const task of [first, second]) expect((await readTask(api, task.id)).statusId).toBe(list.statuses.todo);
  const all = async (): Promise<number> => listAt(await call(api, 'GET', `/lists/${list.id}/tasks?limit=100&showClosed=true`), 'items').length;
  expect(await all()).toBe(4);

  await openTaskPanel(page, list.id, first);
  await taskPanel(page).getByRole('definition').filter({ hasText: 'To do' }).getByRole('button').first().click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect.poll(async () => (await readTask(api, first.id)).statusId).toBe(list.statuses.done);
  expect(await all()).toBe(4);
});

test('[e2e:batch-tag-and-field] adds a tag and saves a field on four tasks, the activity does not say "updated the task", and "Undo" removes what each bulk change put', async ({ page }) => {
  const run = uniqueName('batchfield');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const tagName = `batch ${run}`;
  const fieldName = `Client ${run}`;
  const value = `Acme ${run}`;
  await call(api, 'POST', '/tags', { name: tagName, color: 'blue' });
  await call(api, 'POST', '/fields', { name: fieldName, type: 'text', options: [], listIds: [list.id] });
  const tasks: ApiTask[] = [];
  for (let index = 1; index <= 4; index += 1) tasks.push(await createTaskApi(api, list.id, `Task ${String(index)} ${run}`));
  const [one] = tasks;
  if (one === undefined) throw new Error('task missing');
  await page.goto(`/lists/${list.id}`);

  const addTag = async (): Promise<void> => {
    await selectTasks(page, tasks);
    const tagged = postResponse(page, '/tasks/bulk');
    await bulkBar(page).getByRole('button', { name: 'Tags' }).click();
    await page.getByRole('option', { name: tagName }).click();
    expect((await tagged).status()).toBe(200);
    for (const task of tasks) await expect(visibleText(taskRow(page, task.title), tagName)).toBeVisible();
  };

  await addTag();
  await expect(page.getByText('4 tasks changed', { exact: true })).toBeVisible();
  const undoTag = postResponse(page, '/tasks/bulk/undo');
  await toastButton(page, 'Undo').click();
  expect((await undoTag).status()).toBe(200);
  await expect(page.getByText('4 tasks went back to how they were', { exact: true })).toBeVisible();
  for (const task of tasks) await expect(taskRow(page, task.title).getByText(tagName, { exact: true }).filter({ visible: true })).toHaveCount(0);

  await addTag();
  const valued = postResponse(page, '/tasks/bulk');
  await bulkBar(page).getByRole('button', { name: 'Custom fields' }).click();
  await page.getByRole('option', { name: fieldName }).click();
  await page.getByRole('textbox', { name: `${fieldName} value` }).fill(value);
  await page.getByRole('button', { name: 'Apply' }).click();
  expect((await valued).status()).toBe(200);
  for (const task of tasks) await expect(visibleText(taskRow(page, task.title), value)).toBeVisible();

  await taskRow(page, one.title).getByRole('button', { name: one.title, exact: true }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: one.title, level: 2 })).toBeVisible();
  await panel.getByRole('tab', { name: 'Activity' }).click();
  await expect(panel.getByText('added tag').first()).toBeVisible();
  await expect(panel.getByText(`changed field ${fieldName}`)).toBeVisible();
  await expect(panel.getByText('updated the task')).toHaveCount(0);

  const undoField = postResponse(page, '/tasks/bulk/undo');
  await toastButton(page, 'Undo').first().click();
  const undone = await undoField;
  expect(undone.status()).toBe(200);
  expect(listAt(await undone.json(), 'items').map((item) => textAt(item, 'effect'))).toEqual(['restored', 'restored', 'restored', 'restored']);
  for (const task of tasks) {
    await expect(taskRow(page, task.title).getByText(value, { exact: true }).filter({ visible: true })).toHaveCount(0);
    await expect(visibleText(taskRow(page, task.title), tagName)).toBeVisible();
  }
});

async function bulkPriorityNotice(page: Page, count: number): Promise<Locator> {
  const bulk = postResponse(page, '/tasks/bulk');
  await bulkBar(page).getByRole('button', { name: 'Priority' }).click();
  await page.getByRole('menuitem', { name: 'High' }).click();
  expect((await bulk).status()).toBe(200);
  const notice = page.locator('[data-sonner-toast]').filter({ hasText: `${String(count)} tasks changed` });
  await expect(notice).toBeVisible();
  await expect(bulkBar(page)).toBeVisible();
  return notice;
}

async function expectNoticeAboveBar(page: Page, notice: Locator): Promise<Box> {
  const barBox = await settledBox(page, bulkBar(page));
  const noticeBox = await settledBox(page, notice);
  expect(overlaps(noticeBox, barBox)).toBe(false);
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(barBox.y);
  return barBox;
}

async function expectMoreFreeUnderPointer(page: Page, notice: Locator): Promise<void> {
  await notice.getByRole('button', { name: 'Undo', exact: true }).hover();
  await bulkBar(page).getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('menu')).toContainText('Set or change');
  await expect(notice).toBeVisible();
}

test('[e2e:batch-notice-outside-bar] short list: the "Undo" notice sits above the bulk bar and does not cover the "More" button', async ({ page }) => {
  const run = uniqueName('batchnotice');
  await signIn(page);
  const { tasks } = await listWithTasks(page, run, 3);

  await selectTasks(page, tasks);
  const notice = await bulkPriorityNotice(page, 3);
  await expectNoticeAboveBar(page, notice);
  await expectMoreFreeUnderPointer(page, notice);
});

test('[e2e:batch-notice-outside-bar] list scrolled to the end: the notice follows the bar, which rises above the content margin', async ({ page }) => {
  const run = uniqueName('batchnoticeend');
  await signIn(page);
  const { tasks } = await listWithTasks(page, run, 30);
  await expect(taskRow(page, tasks[tasks.length - 1]?.title ?? '')).toBeVisible();

  await selectTasks(page, tasks.slice(0, 3));
  const notice = await bulkPriorityNotice(page, 3);
  await expect
    .poll(() =>
      page.locator('main#content').evaluate((main) => {
        main.scrollTop = main.scrollHeight;
        return main.scrollHeight > main.clientHeight && main.scrollTop + main.clientHeight >= main.scrollHeight - 1;
      }),
    )
    .toBe(true);

  const barBox = await expectNoticeAboveBar(page, notice);
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error('no window size');
  expect(viewport.height - (barBox.y + barBox.height)).toBeGreaterThan(24);
  await expectMoreFreeUnderPointer(page, notice);
});
