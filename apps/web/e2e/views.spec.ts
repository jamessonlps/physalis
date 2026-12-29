import { expect, test, type Locator, type Page, type Response } from '@playwright/test';

import {
  addDaysIso,
  call,
  cardOf,
  dragWithMouse,
  formatDate,
  groupRegion,
  idOf,
  listAt,
  makeField,
  makeList,
  makeTag,
  makeTask,
  makeTasks,
  makeView,
  nextMondayIso,
  numberAt,
  optionId,
  panelProperty,
  setFieldValue,
  setTaskTags,
  taskPatch,
  taskRows,
  todayIso,
  unsavedBar,
  valueAt,
  viewOptions,
  viewsOf,
  viewTabs,
  workspaceOf,
} from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

function tab(page: Page, name: string): Locator {
  return viewTabs(page).getByRole('link', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}( Unsaved changes)?$`) });
}

const isViewWrite = (method: string) => (response: Response): boolean =>
  response.request().method() === method && /\/lists\/[^/]+\/(views(\/[^/]+)?|origin-views)$/.test(response.url());

async function chooseSort(page: Page, label: string): Promise<void> {
  await page.getByRole('combobox', { name: 'Sort by' }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
}

async function chooseGroup(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: /^Group:/ }).click();
  await page.getByRole('radio', { name: label, exact: true }).click();
  await page.keyboard.press('Escape');
}

async function hideColumn(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: /^Columns/ }).click();
  await page.getByRole('checkbox', { name: label, exact: true }).click();
  await page.keyboard.press('Escape');
}

function columnsButton(page: Page): Locator {
  return page.getByRole('button', { name: /^Columns \d+$/ });
}

function groupButton(page: Page): Locator {
  return page.getByRole('button', { name: /^Group:/ });
}

test('[e2e:saved-views] changes filter, sorting, columns and grouping, discards, saves the origin and as new, renames, duplicates, deletes and creates a Board', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'views');
  const run = uniqueName('v');
  await makeTasks(page, workspaceId, list.listId, [
    { title: `Urgent ${run}`, priority: 'urgent', dueDate: '2030-03-01' },
    { title: `High ${run}`, priority: 'high', dueDate: '2030-01-01' },
    { title: `Normal ${run}`, priority: 'normal', dueDate: '2030-02-01' },
  ]);
  const level = await makeField(page, workspaceId, uniqueName('Level'), 'dropdown', [list.listId], ['Lowest', 'Highest']);
  const failures: string[] = [];
  const unkeyed: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 400) failures.push(`${String(response.status())} ${response.request().method()} ${response.url()}`);
  });
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/api/workspaces/') && request.headers()['idempotency-key'] === undefined) {
      unkeyed.push(`${request.method()} ${request.url()}`);
    }
  });

  expect(await viewsOf(page, workspaceId, list.listId)).toEqual([]);
  await page.goto(`/lists/${list.listId}`);
  await expect(tab(page, 'List')).toHaveAttribute('aria-current', 'page');
  await expect(tab(page, 'Board')).toBeVisible();
  await expect(unsavedBar(page)).toHaveCount(0);
  const initialColumns = await columnsButton(page).textContent();

  const writesBefore: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && /\/(views|origin-views)/.test(request.url())) writesBefore.push(request.url());
  });
  const applyLocalChanges = async (): Promise<void> => {
    await chooseSort(page, 'Priority');
    await hideColumn(page, 'Estimate');
    await chooseGroup(page, 'Priority');
  };
  await applyLocalChanges();
  await expect(unsavedBar(page)).toContainText('Unsaved changes in List');
  await expect(page.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
  await expect(unsavedBar(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await expect(unsavedBar(page).getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(unsavedBar(page).getByRole('button', { name: 'Save as new view' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toContainText('Priority');
  await expect(groupButton(page)).toContainText('Priority');
  await expect(columnsButton(page)).not.toHaveText(initialColumns ?? '');
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toHaveCount(0);
  expect(writesBefore).toEqual([]);

  await unsavedBar(page).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByText('Changes discarded', { exact: true })).toBeVisible();
  await expect(page.getByText('List went back to what was saved.')).toBeVisible();
  await expect(unsavedBar(page)).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toContainText('Manual');
  await expect(groupButton(page)).toContainText('Status');
  await expect(columnsButton(page)).toHaveText(initialColumns ?? '');
  expect(writesBefore).toEqual([]);

  await applyLocalChanges();
  const savedOrigin = page.waitForResponse(isViewWrite('PUT'));
  await unsavedBar(page).getByRole('button', { name: 'Save', exact: true }).click();
  const originResponse = await savedOrigin;
  expect(originResponse.status()).toBe(200);
  expect(originResponse.request().postDataJSON()).toMatchObject({ kind: 'list', expectedRevision: null });
  const originBody: unknown = await originResponse.json();
  expect(valueAt(originBody, 'name')).toBe('List');
  expect(valueAt(originBody, 'builtIn')).toBe(true);
  expect(numberAt(originBody, 'revision')).toBe(1);
  await expect(page.getByText('View saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toContainText('Priority');
  await expect(groupButton(page)).toContainText('Priority');
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toHaveCount(0);
  await expect(unsavedBar(page)).toHaveCount(0);

  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  await page.getByRole('checkbox', { name: 'High', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(unsavedBar(page)).toBeVisible();
  await unsavedBar(page).getByRole('button', { name: 'Save as new view' }).click();
  const onlyHigh = `Only high ${run}`;
  await page.getByLabel('New view name').fill(onlyHigh);
  const created = page.waitForResponse(isViewWrite('POST'));
  await page.getByRole('button', { name: 'Create view' }).click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  const highViewId = idOf(await createdResponse.json(), 'id');
  await expect(page.getByText('View created', { exact: true })).toBeVisible();
  await expect(page.getByText(`${onlyHigh}. List stays as it was.`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`view=${highViewId}`));
  await expect(tab(page, onlyHigh)).toHaveAttribute('aria-current', 'page');
  await expect(taskRows(page)).toHaveCount(1);
  await tab(page, 'List').click();
  await expect(tab(page, 'List')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toContainText('Priority');
  await expect(groupButton(page)).toContainText('Priority');
  await expect(taskRows(page)).toHaveCount(3);
  await expect(unsavedBar(page)).toHaveCount(0);

  const renamed = `High ${run}`;
  await page.getByRole('button', { name: `Actions for view ${onlyHigh}` }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByRole('textbox', { name: 'View name' }).fill(renamed);
  const renameWrite = page.waitForResponse(isViewWrite('PATCH'));
  await page.keyboard.press('Enter');
  expect((await renameWrite).status()).toBe(200);
  await expect(page.getByText('View renamed', { exact: true })).toBeVisible();
  await expect(tab(page, renamed)).toBeVisible();

  await page.getByRole('button', { name: `Actions for view ${renamed}` }).click();
  const duplicated = page.waitForResponse(isViewWrite('POST'));
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  expect((await duplicated).status()).toBe(201);
  const copyName = `${renamed} (copy)`;
  await expect(page.getByText('View duplicated', { exact: true })).toBeVisible();
  await expect(tab(page, copyName)).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: `Actions for view ${copyName}` }).click();
  await page.getByRole('menuitem', { name: 'Delete view' }).click();
  const deleted = page.waitForResponse(isViewWrite('DELETE'));
  await page.getByRole('button', { name: 'Delete view', exact: true }).click();
  expect((await deleted).status()).toBe(200);
  await expect(page.getByText('View deleted', { exact: true })).toBeVisible();
  await expect(tab(page, copyName)).toHaveCount(0);
  await expect(tab(page, 'List')).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/view=/);

  const boardName = `New board ${run}`;
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await page.getByLabel('View name').fill(boardName);
  await page.getByRole('radio', { name: 'Board', exact: true }).click();
  const boardCreated = page.waitForResponse(isViewWrite('POST'));
  await page.getByRole('button', { name: 'Create view' }).click();
  const boardResponse = await boardCreated;
  expect(boardResponse.status()).toBe(201);
  const boardId = idOf(await boardResponse.json(), 'id');
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'View created' }).filter({ hasText: boardName })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}/board\\?view=${boardId}`));
  await expect(tab(page, boardName)).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(viewTabs(page).getByRole('link')).toHaveText(['Board', 'List', renamed, boardName]);

  await tab(page, 'Board').click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}/board$`));
  await chooseGroup(page, level.name);
  for (const label of ['Lowest', 'Highest', 'No value']) await expect(groupRegion(page, label)).toBeVisible();
  const boardOrigin = page.waitForResponse(isViewWrite('PUT'));
  await unsavedBar(page).getByRole('button', { name: 'Save', exact: true }).click();
  const boardOriginResponse = await boardOrigin;
  expect(boardOriginResponse.status()).toBe(200);
  expect(boardOriginResponse.request().postDataJSON()).toMatchObject({ kind: 'board', expectedRevision: null });
  await expect(page.getByText('View saved', { exact: true })).toBeVisible();
  await page.reload();
  for (const label of ['Lowest', 'Highest', 'No value']) await expect(groupRegion(page, label)).toBeVisible();
  const rows = await viewsOf(page, workspaceId, list.listId);
  expect(rows.map((row) => [valueAt(row, 'name'), valueAt(row, 'builtIn'), valueAt(row, 'revision')])).toEqual([
    ['List', true, 1],
    ['Board', true, 1],
    [renamed, false, 2],
    [boardName, false, 1],
  ]);

  await tab(page, 'List').click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}$`));
  await chooseSort(page, 'Due date');
  const resaved = page.waitForResponse(isViewWrite('PUT'));
  await unsavedBar(page).getByRole('button', { name: 'Save', exact: true }).click();
  const resavedResponse = await resaved;
  expect(resavedResponse.status()).toBe(200);
  expect(resavedResponse.request().postDataJSON()).toMatchObject({ kind: 'list', expectedRevision: 1 });
  expect(numberAt(await resavedResponse.json(), 'revision')).toBe(2);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Sort by' })).toContainText('Due date');

  expect(unkeyed).toEqual([]);
  expect(failures).toEqual([]);
});

test('[e2e:saved-views-conflict] two tabs save the same view: the second gets the 409, the conflict toast and keeps the draft', async ({ context, page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'conflict');
  await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task'), priority: 'high' });
  const shared = await makeView(page, workspaceId, list.listId, 'list', uniqueName('Shared'));
  const url = `/lists/${list.listId}?view=${shared.id}`;

  const second = await context.newPage();
  await page.goto(url);
  await second.goto(url);
  await expect(unsavedBar(page)).toHaveCount(0);
  await expect(unsavedBar(second)).toHaveCount(0);

  await chooseSort(page, 'Priority');
  const firstSave = page.waitForResponse(isViewWrite('PATCH'));
  await unsavedBar(page).getByRole('button', { name: 'Save', exact: true }).click();
  const firstResponse = await firstSave;
  expect(firstResponse.status()).toBe(200);
  expect(numberAt(await firstResponse.json(), 'revision')).toBe(2);
  await expect(page.getByText('View saved', { exact: true })).toBeVisible();

  await chooseGroup(second, 'Priority');
  const secondSave = second.waitForResponse(isViewWrite('PATCH'));
  const reread = second.waitForResponse((response) => response.request().method() === 'GET' && /\/lists\/[^/]+\/views$/.test(response.url()));
  await unsavedBar(second).getByRole('button', { name: 'Save', exact: true }).click();
  const conflict = await secondSave;
  expect(conflict.status()).toBe(409);
  expect(valueAt(await conflict.json(), 'error', 'details', 'reason')).toBe('revision');
  await reread;
  await expect(second.getByText('The view changed in another tab. We reloaded the views; your changes are still in the draft.')).toBeVisible();
  await expect(second.getByText('View saved', { exact: true })).toHaveCount(0);
  await expect(unsavedBar(second)).toBeVisible();
  await expect(groupButton(second)).toContainText('Priority');

  await unsavedBar(second).getByRole('button', { name: 'Discard' }).click();
  await expect(unsavedBar(second)).toHaveCount(0);
  await expect(second.getByRole('combobox', { name: 'Sort by' })).toContainText('Priority');
  await expect(groupButton(second)).toContainText('Status');

  const originList = await makeList(page, workspaceId, 'conflict origin');
  await page.goto(`/lists/${originList.listId}`);
  await second.goto(`/lists/${originList.listId}`);
  await chooseSort(page, 'Priority');
  const originFirst = page.waitForResponse(isViewWrite('PUT'));
  await unsavedBar(page).getByRole('button', { name: 'Save', exact: true }).click();
  expect((await originFirst).status()).toBe(200);
  await chooseSort(second, 'Due date');
  const originSecond = second.waitForResponse(isViewWrite('PUT'));
  await unsavedBar(second).getByRole('button', { name: 'Save', exact: true }).click();
  const originConflict = await originSecond;
  expect(originConflict.request().postDataJSON()).toMatchObject({ expectedRevision: null });
  expect(originConflict.status()).toBe(409);
  await expect(second.getByText('The view changed in another tab. We reloaded the views; your changes are still in the draft.')).toBeVisible();
  await expect(unsavedBar(second)).toBeVisible();
});

test('[e2e:view-prune] deleting the tag and the field in "Settings" prunes the filter, column, card field and grouping of the views (and of the origin)', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'prune');
  const run = uniqueName('p');
  const tagName = `Prune ${run}`;
  const tagId = await makeTag(page, workspaceId, tagName);
  const level = await makeField(page, workspaceId, `Level ${run}`, 'dropdown', [list.listId], ['Lowest', 'Highest']);
  const task = await makeTask(page, workspaceId, list.listId, { title: `Task ${run}` });
  await setTaskTags(page, workspaceId, task, [tagId]);
  await setFieldValue(page, workspaceId, task, level.id, optionId(level, 'Highest'));
  const fieldRef = `field:${level.id}`;
  const filtered = await makeView(page, workspaceId, list.listId, 'list', `Filtered ${run}`, { tagIds: [tagId], columns: ['priority', fieldRef] });
  const boardByField = await makeView(page, workspaceId, list.listId, 'board', `Board by field ${run}`, { groupBy: fieldRef, cardFieldIds: [level.id] });
  await call(page, 'PUT', `/workspaces/${workspaceId}/lists/${list.listId}/origin-views`, {
    kind: 'list',
    expectedRevision: null,
    options: viewOptions({ tagIds: [tagId] }),
  });

  const openFiltered = async (): Promise<void> => {
    await page.goto(`/lists/${list.listId}?view=${filtered.id}`);
    await expect(tab(page, `Filtered ${run}`)).toHaveAttribute('aria-current', 'page');
  };
  const tagFilterChecked = async (): Promise<Locator> => {
    await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
    return page.getByRole('checkbox', { name: tagName });
  };

  await openFiltered();
  await expect(await tagFilterChecked()).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-slot="task-row-header"]').first().locator(`[title="${level.name}"]`)).toBeVisible();
  await page.goto(`/lists/${list.listId}`);
  await expect(await tagFilterChecked()).toBeChecked();
  await page.keyboard.press('Escape');
  await page.goto(`/lists/${list.listId}/board?view=${boardByField.id}`);
  for (const label of ['Lowest', 'Highest', 'No value']) await expect(groupRegion(page, label)).toBeVisible();
  await expect(cardOf(page, task.title).locator('dl')).toContainText(level.name);

  await call(page, 'PATCH', `/workspaces/${workspaceId}/fields/${level.id}`, { listIds: [] });
  await page.reload();
  await expect(groupRegion(page, 'To do')).toBeVisible();
  await expect(groupRegion(page, 'Lowest')).toHaveCount(0);
  const stored = (await viewsOf(page, workspaceId, list.listId)).find((row) => valueAt(row, 'id') === boardByField.id);
  expect(valueAt(stored, 'options', 'groupBy')).toBe(fieldRef);
  expect(valueAt(stored, 'revision')).toBe(1);
  await call(page, 'PATCH', `/workspaces/${workspaceId}/fields/${level.id}`, { listIds: [list.listId] });
  await page.reload();
  for (const label of ['Lowest', 'Highest', 'No value']) await expect(groupRegion(page, label)).toBeVisible();

  await page.goto('/settings/tags');
  await page.getByRole('button', { name: `Delete the tag ${tagName}`, exact: true }).click();
  const tagDeleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && /\/tags\/[^/]+$/.test(response.url()));
  await page.getByRole('button', { name: 'Delete tag', exact: true }).click();
  expect((await tagDeleted).status()).toBe(200);
  await expect(page.getByText('Tag deleted', { exact: true })).toBeVisible();

  await page.goto('/settings/fields');
  await page.getByRole('button', { name: `Delete the field ${level.name}`, exact: true }).click();
  const fieldDeleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && /\/fields\/[^/]+$/.test(response.url()));
  await page.getByRole('button', { name: 'Delete field', exact: true }).click();
  expect((await fieldDeleted).status()).toBe(200);
  await expect(page.getByText('Field deleted', { exact: true })).toBeVisible();

  await openFiltered();
  await expect(page.locator('[data-slot="task-row-header"]').first().locator(`[title="${level.name}"]`)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Filter$/ })).toBeVisible();
  await expect(unsavedBar(page)).toHaveCount(0);
  await page.goto(`/lists/${list.listId}`);
  await expect(page.getByRole('button', { name: /^Filter$/ })).toBeVisible();
  await expect(unsavedBar(page)).toHaveCount(0);
  await page.goto(`/lists/${list.listId}/board?view=${boardByField.id}`);
  await expect(groupRegion(page, 'To do')).toBeVisible();
  await expect(groupRegion(page, 'Lowest')).toHaveCount(0);
  await expect(cardOf(page, task.title).locator('dl')).toHaveCount(0);
  await expect(unsavedBar(page)).toHaveCount(0);

  const rows = await viewsOf(page, workspaceId, list.listId);
  const byName = (name: string): unknown => rows.find((row) => valueAt(row, 'name') === name);
  expect(valueAt(byName(`Filtered ${run}`), 'revision')).toBe(3);
  expect(valueAt(byName(`Filtered ${run}`), 'options', 'tagIds')).toEqual([]);
  expect(valueAt(byName(`Filtered ${run}`), 'options', 'columns')).toEqual(['priority']);
  expect(valueAt(byName(`Board by field ${run}`), 'revision')).toBe(2);
  expect(valueAt(byName(`Board by field ${run}`), 'options', 'groupBy')).toBe('status');
  expect(valueAt(byName(`Board by field ${run}`), 'options', 'cardFieldIds')).toEqual([]);
  expect(valueAt(byName('List'), 'options', 'tagIds')).toEqual([]);
  expect(valueAt(byName('List'), 'revision')).toBe(2);
});

test('[e2e:group-by-priority] 120 tasks grouped by priority load the three pages, 40 per group, with no dragging and with the rule in the bar; by status dragging reorders', async ({ page }) => {
  test.slow();
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'priority');
  const run = uniqueName('g');
  const priorities = ['urgent', 'high', 'normal'] as const;
  const specs = Array.from({ length: 120 }, (_, index) => ({
    title: `T${String(index + 1).padStart(3, '0')} ${run}`,
    priority: priorities[index % 3] ?? 'normal',
  }));
  await makeTasks(page, workspaceId, list.listId, specs, 10);

  const taskReads: string[] = [];
  const reorders: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && new RegExp(`/lists/${list.listId}/tasks\\?`).test(request.url())) taskReads.push(request.url());
    if (request.method() === 'POST' && /\/tasks\/[^/]+\/reorder$/.test(request.url())) reorders.push(request.url());
  });

  await page.goto(`/lists/${list.listId}`);
  await expect(taskRows(page)).toHaveCount(50);
  await expect(page.getByText('50 of 120 loaded')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load 50 more tasks' })).toBeVisible();
  expect(taskReads).toHaveLength(1);
  expect(taskReads[0]).toContain('limit=50');
  expect(taskReads[0]).not.toContain('cursor=');

  await chooseGroup(page, 'Priority');
  for (const label of ['Urgent', 'High', 'Normal']) {
    await expect(groupRegion(page, label).locator('[data-slot="task-row"]')).toHaveCount(40);
    await expect(page.getByRole('region', { name: `${label} 40` })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: /^Load (?:\d+ )?more/ })).toHaveCount(0);
  await expect(page.getByText('120 open tasks')).toBeVisible();
  expect(taskReads.length).toBeGreaterThanOrEqual(3);
  expect(taskReads.filter((url) => url.includes('cursor=')).length).toBeGreaterThanOrEqual(2);

  await expect(page.getByRole('button', { name: /^Move TASK-/ })).toHaveCount(0);
  await expect(page.getByText('To reorder, group by status.').first()).toBeVisible();
  await chooseSort(page, 'Priority');
  await expect(page.getByText('To reorder, group by status.').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Move TASK-/ })).toHaveCount(0);
  expect(reorders).toEqual([]);

  await chooseSort(page, 'Manual');
  await chooseGroup(page, 'Status');
  const todo = groupRegion(page, 'To do');
  await expect(todo.locator('[data-slot="task-row"]').first()).toBeVisible();
  const titles = (): Promise<string[]> => todo.locator('[data-slot="task-row"]').getByRole('button', { name: run }).allTextContents();
  const before = await titles();
  expect(before.length).toBeGreaterThan(2);
  const first = before[0] ?? '';
  const second = before[1] ?? '';
  const handle = todo.getByRole('button', { name: /^Move TASK-/ }).first();
  const targetRow = todo.locator('[data-slot="task-row"]').nth(1);
  const reordered = page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/reorder$/.test(response.url()));
  await dragWithMouse(page, handle, targetRow, 'center');
  expect((await reordered).status()).toBe(200);
  await expect.poll(async () => (await titles()).slice(0, 2)).toEqual([second, first]);
  await page.reload();
  await expect(todo.locator('[data-slot="task-row"]').first()).toBeVisible();
  expect((await titles()).slice(0, 2)).toEqual([second, first]);
});

test('[e2e:group-by-tag-and-field] List and Board grouped by tag and by field, with the no-value group; dropping the card changes the field value and does not touch the tags', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'group');
  const run = uniqueName('a');
  const home = `Home ${run}`;
  const work = `Work ${run}`;
  const homeId = await makeTag(page, workspaceId, home);
  const workId = await makeTag(page, workspaceId, work);
  const level = await makeField(page, workspaceId, `Level ${run}`, 'dropdown', [list.listId], ['Lowest', 'Highest']);
  const [one, two, three, four] = await makeTasks(page, workspaceId, list.listId, ['One', 'Two', 'Three', 'Four'].map((title) => ({ title: `${title} ${run}` })));
  if (one === undefined || two === undefined || three === undefined || four === undefined) throw new Error('task missing');
  await setTaskTags(page, workspaceId, one, [homeId, workId]);
  await setTaskTags(page, workspaceId, two, [homeId]);
  await setTaskTags(page, workspaceId, three, [workId]);
  await setFieldValue(page, workspaceId, one, level.id, optionId(level, 'Highest'));
  await setFieldValue(page, workspaceId, two, level.id, optionId(level, 'Lowest'));

  const rowsIn = (name: string): Locator => groupRegion(page, name).locator('[data-slot="task-row"]');

  await page.goto(`/lists/${list.listId}`);
  await chooseGroup(page, 'Tag');
  await expect(rowsIn(home)).toHaveCount(2);
  await expect(rowsIn(work)).toHaveCount(2);
  await expect(rowsIn('No tag')).toHaveCount(1);
  await expect(rowsIn(home).filter({ hasText: one.title })).toHaveCount(1);
  await expect(rowsIn(work).filter({ hasText: one.title })).toHaveCount(1);
  await expect(page.getByText('4 open tasks')).toBeVisible();

  await chooseGroup(page, level.name);
  await expect(rowsIn('Highest')).toHaveCount(1);
  await expect(rowsIn('Lowest')).toHaveCount(1);
  await expect(rowsIn('No value')).toHaveCount(2);

  await page.goto(`/lists/${list.listId}/board`);
  await expect(groupRegion(page, 'To do')).toBeVisible();
  await chooseGroup(page, level.name);
  for (const label of ['Highest', 'Lowest', 'No value']) await expect(groupRegion(page, label)).toBeVisible();
  await chooseGroup(page, 'Tag');
  for (const label of [home, work, 'No tag']) await expect(groupRegion(page, label)).toBeVisible();
  await chooseGroup(page, level.name);

  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && /\/api\/workspaces\//.test(request.url())) writes.push(`${request.method()} ${request.url().replace(/^.*\/api/, '')}`);
  });
  const dropped = page.waitForResponse((response) => response.request().method() === 'PATCH' && /\/tasks\/[^/]+\/fields$/.test(response.url()));
  await dragWithMouse(page, groupRegion(page, 'Lowest').locator('[data-slot="board-card"]').filter({ hasText: two.title }), groupRegion(page, 'Highest'), 'center');
  const dropResponse = await dropped;
  expect(dropResponse.status()).toBe(200);
  expect(dropResponse.request().postDataJSON()).toEqual({ changes: [{ fieldId: level.id, value: optionId(level, 'Highest') }] });
  await expect(groupRegion(page, 'Highest').locator('[data-slot="board-card"]').filter({ hasText: two.title })).toBeVisible();
  expect(writes.some((write) => /\/tags/.test(write))).toBe(false);

  await page.reload();
  await expect(groupRegion(page, 'To do')).toBeVisible();
  await expect(groupButton(page)).toContainText('Status');
  expect(valueAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${two.ref}/fields`), 'fields', level.id)).toBe(optionId(level, 'Highest'));
  const tagsOfTwo = await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${two.ref}/tags`);
  expect(listAt(tagsOfTwo, 'items').map((tag) => idOf(tag, 'id'))).toEqual([homeId]);
});

test('[e2e:date-shortcuts] the panel’s date picker: "Today", "Tomorrow", "Next week", "No date" and free text, persisting across a reload, with no native date input', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'dates');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task with dates') });
  const today = todayIso();
  const year = today.slice(0, 4);

  const open = async (): Promise<Locator> => {
    await page.goto(`/lists/${list.listId}?task=${task.ref}`);
    const panel = taskPanel(page);
    await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
    return panel;
  };
  const picker = (): Locator => page.getByRole('textbox', { name: 'Due date', exact: true });
  const stored = async (): Promise<unknown> => valueAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}`), 'dueDate');

  const choose = async (act: (panel: Locator) => Promise<void>, expected: string | null): Promise<void> => {
    const panel = await open();
    await panelProperty(panel, 'Due date').click();
    await expect(page.locator('input[type="date"]')).toHaveCount(0);
    const saved = taskPatch(page);
    await act(panel);
    const response = await saved;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ changes: { dueDate: expected } });
    expect(await stored()).toBe(expected);
    const reloaded = await open();
    await expect(panelProperty(reloaded, 'Due date')).toContainText(expected === null ? 'Empty' : formatDate(expected));
    expect(await stored()).toBe(expected);
  };

  await choose(() => page.getByRole('button', { name: /^Today/ }).click(), today);
  await choose(() => page.getByRole('button', { name: /^Tomorrow/ }).click(), addDaysIso(today, 1));
  await choose(() => page.getByRole('button', { name: /^Next week/ }).click(), nextMondayIso(today));
  await choose(() => page.getByRole('button', { name: 'No date', exact: true }).click(), null);
  const typeIt = async (text: string): Promise<void> => {
    await picker().fill(text);
    await page.keyboard.press('Enter');
  };
  await choose(() => typeIt('today'), today);
  await choose(() => typeIt('tomorrow'), addDaysIso(today, 1));
  await choose(() => typeIt('10/27'), `${year}-10-27`);

  const panel = await open();
  await panelProperty(panel, 'Due date').click();
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH') writes.push(request.url());
  });
  await picker().fill('abc');
  await page.keyboard.press('Enter');
  await expect(page.getByText("Couldn't read that date. Type it like 10/30 or 10/30/2026.")).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panelProperty(panel, 'Due date')).toContainText(formatDate(`${year}-10-27`));
  expect(writes).toEqual([]);
  expect(await stored()).toBe(`${year}-10-27`);
});
