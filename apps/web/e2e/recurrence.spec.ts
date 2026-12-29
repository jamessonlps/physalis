import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  addDaysIso,
  call,
  cardOf,
  dayOfMonthAfter,
  dragWithMouse,
  firstWeekdayFrom,
  formatDate,
  groupRegion,
  idOf,
  listAt,
  makeField,
  makeList,
  makeTag,
  makeTask,
  numberAt,
  panelProperty,
  setFieldValue,
  setTaskTags,
  todayIso,
  valueAt,
  workspaceOf,
  type MadeTask,
} from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

async function openPanel(page: Page, listId: string, ref: string): Promise<Locator> {
  await page.goto(`/lists/${listId}?task=${ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible();
  return panel;
}

async function setStatus(page: Page, panel: Locator, status: string): Promise<void> {
  await panelProperty(panel, 'Status').click();
  await page.getByRole('menuitem', { name: status, exact: true }).click();
}

const isTaskPatch = (response: { request: () => { method: () => string }; url: () => string }): boolean =>
  response.request().method() === 'PATCH' && /\/tasks\/[^/]+$/.test(response.url());

const isReorder = (response: { request: () => { method: () => string }; url: () => string }): boolean =>
  response.request().method() === 'POST' && /\/tasks\/[^/]+\/reorder$/.test(response.url());

function occurrenceToast(page: Page): Locator {
  return page.getByText('Next occurrence created', { exact: true });
}

async function setRecurrence(page: Page, workspaceId: string, task: MadeTask, rule: unknown): Promise<void> {
  await call(page, 'PUT', `/workspaces/${workspaceId}/tasks/${task.id}/recurrence`, { recurrence: { rule, from: 'due' } });
}

test('[e2e:recurrence] weekly rule in the panel, close the task, toast with "Open" and the occurrence with the next date and the source’s activity', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'repeats');
  const due = firstWeekdayFrom(addDaysIso(todayIso(), 14), 4);
  const next = addDaysIso(due, 5);
  const title = uniqueName('electricity bill');
  const task = await makeTask(page, workspaceId, list.listId, { title, dueDate: due });
  const revisionBefore = numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}`), 'revision');

  let panel = await openPanel(page, list.listId, task.ref);
  await expect(panelProperty(panel, 'Repeat')).toHaveText("Doesn't repeat");
  await panelProperty(panel, 'Repeat').click();
  await page.getByRole('combobox', { name: 'Repeat' }).click();
  await page.getByRole('option', { name: 'Every week, on chosen days' }).click();
  await page.getByRole('button', { name: 'Tuesday' }).click();
  await page.getByRole('button', { name: 'Thursday' }).click();
  await expect(page.getByRole('radio', { name: 'The task due date' })).toBeChecked();
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && /\/tasks\/[^/]+\/recurrence$/.test(response.url()));
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(200);
  const savedBody: unknown = await savedResponse.json();
  expect(valueAt(savedBody, 'recurrence')).toEqual({ rule: { kind: 'weekly', weekdays: [2, 4] }, from: 'due' });
  await expect(panelProperty(panel, 'Repeat')).toHaveText('Every week: Tue, Thu');
  expect(numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}`), 'revision')).toBe(revisionBefore);

  panel = await openPanel(page, list.listId, task.ref);
  await expect(panelProperty(panel, 'Repeat')).toHaveText('Every week: Tue, Thu');

  const closed = page.waitForResponse(isTaskPatch);
  await setStatus(page, panel, 'Done');
  const closedResponse = await closed;
  expect(closedResponse.status()).toBe(200);
  const spawnedRef = idOf(await closedResponse.json(), 'spawnedRef');
  await expect(occurrenceToast(page)).toBeVisible();
  await expect(page.getByText(`${spawnedRef} was created open, with the rule's next due date.`)).toBeVisible();

  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(spawnedRef));
  panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(panelProperty(panel, 'Status')).toContainText('To do');
  await expect(panelProperty(panel, 'Due date')).toContainText(formatDate(next));
  await expect(panelProperty(panel, 'Repeat')).toHaveText('Every week: Tue, Thu');

  panel = await openPanel(page, list.listId, task.ref);
  const history = panel.locator('[data-slot="comment-thread"] ol > li');
  await expect(history.filter({ hasText: 'started repeating the task' })).toContainText('Every week: Tue, Thu');
  await expect(history.filter({ hasText: 'created the next occurrence' })).toContainText(`${spawnedRef}, due ${formatDate(next)}`);
});

test('[e2e:recurrence-board-reopen] dragging to done on the Board generates the occurrence; reopening and closing again does not generate another (null spawnedRef)', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'board repeats');
  const due = addDaysIso(todayIso(), 30);
  const title = uniqueName('daily task');
  const task = await makeTask(page, workspaceId, list.listId, { title, dueDate: due });
  await setRecurrence(page, workspaceId, task, { kind: 'daily' });

  await page.goto(`/lists/${list.listId}/board`);
  const todo = groupRegion(page, 'To do');
  const done = groupRegion(page, 'Done');
  await expect(cardOf(page, title)).toHaveCount(1);
  const moved = page.waitForResponse(isReorder);
  await dragWithMouse(page, todo.locator('[data-slot="board-card"]').filter({ hasText: title }), done, 'center');
  const movedResponse = await moved;
  expect(movedResponse.status()).toBe(200);
  const spawnedRef = idOf(await movedResponse.json(), 'spawnedRef');
  await expect(occurrenceToast(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
  await expect(done.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);

  await expect(cardOf(page, title)).toHaveCount(2);
  await expect(todo.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
  const occurrence = await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${spawnedRef}`);
  expect(valueAt(occurrence, 'dueDate')).toBe(addDaysIso(due, 1));
  await expect(occurrenceToast(page)).toBeHidden();

  await done.locator('[data-slot="board-card"]').filter({ hasText: title }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  const reopened = page.waitForResponse(isTaskPatch);
  await setStatus(page, panel, 'To do');
  const reopenedResponse = await reopened;
  expect(reopenedResponse.status()).toBe(200);
  expect(valueAt(await reopenedResponse.json(), 'spawnedRef')).toBeNull();
  const closedAgain = page.waitForResponse(isTaskPatch);
  await setStatus(page, panel, 'Done');
  const closedAgainResponse = await closedAgain;
  expect(closedAgainResponse.status()).toBe(200);
  expect(valueAt(await closedAgainResponse.json(), 'spawnedRef')).toBeNull();
  await expect(occurrenceToast(page)).toHaveCount(0);

  await page.goto(`/lists/${list.listId}/board`);
  await expect(cardOf(page, title)).toHaveCount(2);
  const tasks = listAt(await call(page, 'GET', `/workspaces/${workspaceId}/lists/${list.listId}/tasks?limit=50&showClosed=true`), 'items');
  expect(tasks.filter((item) => valueAt(item, 'title') === title)).toHaveLength(2);
});

test('[e2e:recurrence-inherits] the occurrence carries the tag, the field value, the unticked checklist and the relative reminder, and persists across a reload', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'inherit');
  const run = uniqueName('h');
  const due = dayOfMonthAfter(todayIso(), 2, 15);
  const nextDue = dayOfMonthAfter(due, 1, 15);
  const reminderDay = addDaysIso(nextDue, -1);
  const title = `Task that inherits ${run}`;
  const tagName = `Inherits ${run}`;
  const task = await makeTask(page, workspaceId, list.listId, { title, dueDate: due });
  const tagId = await makeTag(page, workspaceId, tagName);
  await setTaskTags(page, workspaceId, task, [tagId]);
  const client = await makeField(page, workspaceId, `Client ${run}`, 'text', [list.listId]);
  await setFieldValue(page, workspaceId, task, client.id, `Acme ${run}`);
  const checklistId = idOf(await call(page, 'POST', `/workspaces/${workspaceId}/tasks/${task.id}/checklists`, { title: 'Steps' }), 'id');
  const afterFirst = await call(page, 'POST', `/workspaces/${workspaceId}/checklists/${checklistId}/items`, { text: 'Step one' });
  await call(page, 'POST', `/workspaces/${workspaceId}/checklists/${checklistId}/items`, { text: 'Step two' });
  await call(page, 'PATCH', `/workspaces/${workspaceId}/checklists/${checklistId}/items/${idOf(afterFirst, 'items', '0', 'id')}`, { done: true });
  await call(page, 'POST', `/workspaces/${workspaceId}/tasks/${task.id}/reminders`, { kind: 'before_due', daysBefore: 1, time: '09:00' });
  await setRecurrence(page, workspaceId, task, { kind: 'monthly' });

  let panel = await openPanel(page, list.listId, task.ref);
  const closed = page.waitForResponse(isTaskPatch);
  await setStatus(page, panel, 'Done');
  const spawnedRef = idOf(await (await closed).json(), 'spawnedRef');
  await expect(occurrenceToast(page)).toBeVisible();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(spawnedRef));

  const expectOccurrence = async (): Promise<void> => {
    const occurrence = taskPanel(page);
    await expect(occurrence.getByRole('heading', { name: title, level: 2 })).toBeVisible();
    await expect(panelProperty(occurrence, 'Due date')).toContainText(formatDate(nextDue));
    await expect(occurrence.getByText(tagName, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(occurrence.getByRole('button', { name: `${client.name}: Acme ${run}`, exact: true })).toBeVisible();
    const checklist = occurrence.getByRole('region', { name: 'Checklist Steps' });
    await expect(checklist.getByRole('checkbox', { name: 'Check Step one', exact: true })).not.toBeChecked();
    await expect(checklist.getByRole('checkbox', { name: 'Check Step two', exact: true })).not.toBeChecked();
    await expect(checklist.getByRole('checkbox', { checked: true })).toHaveCount(0);
    const reminder = occurrence.locator('[data-slot="reminder-list"] li');
    await expect(reminder).toHaveCount(1);
    await expect(reminder).toContainText('1 day before the due date, at 9:00 AM');
    await expect(reminder).toContainText(`Reminds you on ${formatDate(reminderDay)} at 9:00 AM.`);
  };
  await expectOccurrence();
  await page.reload();
  await expectOccurrence();

  panel = await openPanel(page, list.listId, task.ref);
  await expect(panel.getByRole('region', { name: 'Checklist Steps' }).getByRole('checkbox', { name: 'Uncheck Step one', exact: true })).toBeChecked();
  await expect(panel.locator('[data-slot="reminder-list"] li')).toHaveCount(1);
  await expect(panel.locator('[data-slot="reminder-list"] li')).toContainText('1 day before the due date, at 9:00 AM');
  await expect(panel.locator('[data-slot="reminder-list"] li')).toContainText('Scheduled');
  await expect(panel.locator('[data-slot="reminder-list"] li')).toContainText('The task is closed. The reminder applies again when it is reopened.');
  await expect(panel.locator('[data-slot="reminder-list"] li')).not.toContainText('needs a due date');
});
