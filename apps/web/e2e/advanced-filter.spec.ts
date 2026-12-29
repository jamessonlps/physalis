import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  call,
  escapeRegExp,
  groupRegion,
  idOf,
  linkTasks,
  makeField,
  makeList,
  makeTag,
  makeTasks,
  numberAt,
  setFieldValue,
  setTaskTags,
  signInAccount,
  taskRows,
  unsavedBar,
  valueAt,
  viewsOf,
  viewTabs,
  workspaceOf,
  type MadeTask,
} from './fields-and-views-kit.ts';
import { signIn, uniqueName } from './helpers.ts';

function filterDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Advanced filter' });
}

function filterGroup(page: Page, depth: number): Locator {
  return filterDialog(page).locator(`[data-slot="filter-group"][data-depth="${String(depth)}"]`);
}

async function setCondition(page: Page, group: Locator, position: number, field: string | null, operator: string | null): Promise<void> {
  if (field !== null) {
    await group.getByRole('combobox', { name: `Field of condition ${String(position)}` }).first().click();
    await page.getByRole('option', { name: field, exact: true }).click();
  }
  if (operator !== null) {
    await group.getByRole('combobox', { name: `Operator of condition ${String(position)}` }).first().click();
    await page.getByRole('option', { name: operator, exact: true }).click();
  }
}

async function pickValue(page: Page, group: Locator, label: string, option: string): Promise<void> {
  await group.getByRole('button', { name: `${label} values` }).first().click();
  await page.getByRole('option', { name: new RegExp(escapeRegExp(option)) }).click();
  await page.keyboard.press('Escape');
}

function isTasksReadUrl(listId: string, url: string): boolean {
  return new RegExp(`/lists/${listId}/tasks\\?`).test(url) && url.includes('filter=');
}

test('[e2e:nested-filter] AND with an OR group in the List (server total 7, no duplicates) and on the Board, with the strip and the counter 4', async ({ page }) => {
  test.slow();
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'filter');
  const run = uniqueName('f');
  const tagName = `X ${run}`;
  const tagId = await makeTag(page, workspaceId, tagName);
  const client = await makeField(page, workspaceId, `Client ${run}`, 'text', [list.listId]);

  const specs = [
    ...Array.from({ length: 12 }, (_, index) => ({ title: `U${String(index + 1).padStart(2, '0')} ${run}`, priority: 'urgent' as const })),
    ...Array.from({ length: 48 }, (_, index) => ({ title: `N${String(index + 1).padStart(2, '0')} ${run}`, priority: 'normal' as const })),
  ];
  const made = await makeTasks(page, workspaceId, list.listId, specs, 10);
  const byTitle = (prefix: string): MadeTask => {
    const found = made.find((task) => task.title.startsWith(`${prefix} `));
    if (found === undefined) throw new Error(`task ${prefix} missing`);
    return found;
  };
  for (const prefix of ['U01', 'U02', 'U03', 'N01']) await setTaskTags(page, workspaceId, byTitle(prefix), [tagId]);
  for (const prefix of ['U04', 'U05', 'N01']) await setFieldValue(page, workspaceId, byTitle(prefix), client.id, `Acme ${prefix}`);
  const blocker = byTitle('N02');
  for (const prefix of ['U06', 'U07', 'N01']) await linkTasks(page, workspaceId, blocker, 'blocks', byTitle(prefix));

  const matching = ['U01', 'U02', 'U03', 'U04', 'U05', 'U06', 'U07'];
  const expectSeven = async (): Promise<void> => {
    const rows = taskRows(page);
    await expect(rows).toHaveCount(7);
    const titles = await rows.getByRole('button', { name: new RegExp(`^[UN]\\d{2} ${escapeRegExp(run)}$`) }).allTextContents();
    expect(new Set(titles).size).toBe(7);
    expect(titles.map((title) => title.slice(0, 3)).sort()).toEqual(matching);
  };

  const applyFilter = async (): Promise<void> => {
    await page.getByRole('button', { name: /^Advanced/ }).click();
    const dialog = filterDialog(page);
    await expect(dialog).toBeVisible();
    const root = filterGroup(page, 0);
    await pickValue(page, root, 'Priority', 'Urgent');
    await root.getByRole('button', { name: 'Group', exact: true }).last().click();
    const inner = filterGroup(page, 1);
    await setCondition(page, inner, 1, 'Tag', null);
    await pickValue(page, inner, 'Tag', tagName);
    await inner.getByRole('button', { name: 'Condition', exact: true }).last().click();
    await setCondition(page, inner, 2, client.name, "isn't empty");
    await inner.getByRole('button', { name: 'Condition', exact: true }).last().click();
    await setCondition(page, inner, 3, 'Blocked', null);
    await dialog.getByRole('button', { name: 'Apply filter' }).click();
    await expect(dialog).toBeHidden();
  };
  const summary = `Priority is Urgent and (Tag includes ${tagName} or ${client.name} isn't empty or Is blocked)`;

  await page.goto(`/lists/${list.listId}`);
  await expect(taskRows(page)).toHaveCount(50);
  const firstRead = page.waitForResponse((response) => response.request().method() === 'GET' && isTasksReadUrl(list.listId, response.url()));
  await applyFilter();
  const read = await firstRead;

  await expect(page.locator('[data-slot="advanced-filter-bar"] [data-slot="filter-summary"]')).toHaveText(summary);
  await expect(page.getByRole('button', { name: /^Advanced 4$/ })).toBeVisible();
  expect(read.status()).toBe(200);
  expect(new URL(read.url()).searchParams.has('today')).toBe(false);
  const sent: unknown = JSON.parse(new URL(read.url()).searchParams.get('filter') ?? 'null');
  expect(valueAt(sent, 'combinator')).toBe('and');
  expect(numberAt(await read.json(), 'total')).toBe(7);
  await expectSeven();
  await expect(page.getByRole('button', { name: /^Load (?:\d+ )?more/ })).toHaveCount(0);

  await viewTabs(page).getByRole('link', { name: /^Board/ }).click();
  await expect(page.locator('[data-slot="advanced-filter-bar"]')).toHaveCount(0);
  await applyFilter();
  await expect(page.locator('[data-slot="advanced-filter-bar"] [data-slot="filter-summary"]')).toHaveText(summary);
  await expect(page.locator('[data-slot="board-card"]')).toHaveCount(7);
  await expect(groupRegion(page, 'To do').locator('[data-slot="board-card"]')).toHaveCount(7);
  for (const prefix of matching) await expect(page.locator('[data-slot="board-card"]').filter({ hasText: `${prefix} ${run}` })).toHaveCount(1);
  await expect(page.locator('[data-slot="board-card"]').filter({ hasText: `N01 ${run}` })).toHaveCount(0);
});

test('[e2e:filter-in-saved-view] "Save as new" with the filter, reload, delete the tag and see "Tag includes removed" with the list empty', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'saved filter');
  const run = uniqueName('s');
  const tagName = `X ${run}`;
  const tagId = await makeTag(page, workspaceId, tagName);
  const tasks = await makeTasks(page, workspaceId, list.listId, [
    { title: `A1 ${run}`, priority: 'high' },
    { title: `A2 ${run}`, priority: 'high' },
    { title: `A3 ${run}`, priority: 'high' },
    { title: `N1 ${run}`, priority: 'normal' },
    { title: `N2 ${run}`, priority: 'normal' },
  ]);
  const [a1, a2] = tasks;
  if (a1 === undefined || a2 === undefined) throw new Error('task missing');
  await setTaskTags(page, workspaceId, a1, [tagId]);
  await setTaskTags(page, workspaceId, a2, [tagId]);
  const name = `High with X ${run}`;

  await page.goto(`/lists/${list.listId}`);
  await expect(taskRows(page)).toHaveCount(5);
  await page.getByRole('button', { name: /^Advanced/ }).click();
  const root = filterGroup(page, 0);
  await setCondition(page, root, 1, 'Tag', null);
  await pickValue(page, root, 'Tag', tagName);
  await root.getByRole('button', { name: 'Condition', exact: true }).last().click();
  await pickValue(page, root, 'Priority', 'High');
  await filterDialog(page).getByRole('button', { name: 'Apply filter' }).click();
  const summary = `Tag includes ${tagName} and Priority is High`;
  await expect(page.locator('[data-slot="filter-summary"]').first()).toHaveText(summary);
  await expect(taskRows(page)).toHaveCount(2);

  await unsavedBar(page).getByRole('button', { name: 'Save as new view' }).click();
  await page.getByLabel('New view name').fill(name);
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && /\/lists\/[^/]+\/views$/.test(response.url()));
  await page.getByRole('button', { name: 'Create view' }).click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  expect(createdResponse.request().postDataJSON()).toMatchObject({
    kind: 'list',
    name,
    options: {
      filter: {
        kind: 'group',
        combinator: 'and',
        children: [
          { kind: 'condition', field: 'tag', operator: 'in', value: [tagId] },
          { kind: 'condition', field: 'priority', operator: 'in', value: ['high'] },
        ],
      },
    },
  });
  const viewId = idOf(await createdResponse.json(), 'id');
  await expect(viewTabs(page).getByRole('link', { name })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(new RegExp(`view=${viewId}`));
  await expect(viewTabs(page).getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-slot="filter-summary"]').first()).toHaveText(summary);
  await expect(taskRows(page)).toHaveCount(2);

  await page.goto('/settings/tags');
  await page.getByRole('button', { name: `Delete the tag ${tagName}`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete tag', exact: true }).click();
  await expect(page.getByText('Tag deleted', { exact: true })).toBeVisible();

  await page.goto(`/lists/${list.listId}?view=${viewId}`);
  await expect(page.locator('[data-slot="filter-summary"]').first()).toHaveText('Tag includes removed and Priority is High');
  await expect(taskRows(page)).toHaveCount(0);
  await expect(page.getByText(/No tasks/).first()).toBeVisible();
  await expect(unsavedBar(page)).toHaveCount(0);
  const row = (await viewsOf(page, workspaceId, list.listId)).find((item) => valueAt(item, 'id') === viewId);
  expect(valueAt(row, 'revision')).toBe(1);
  expect(valueAt(row, 'options', 'filter', 'children', '0', 'value')).toEqual([tagId]);
});

test('[e2e:overdue-filter-in-timezone] "is overdue" uses the profile’s "today": with the clock fixed at 11/11 in "São Paulo" and 12/11 in Lisbon', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2026-11-12T01:30:00.000Z'));
  await signInAccount(page, request);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  const workspaceId = await workspaceOf(page);
  await call(page, 'PATCH', '/me', { timezone: 'America/Sao_Paulo' });
  try {
    const list = await makeList(page, workspaceId, 'overdue');
    const run = uniqueName('t');
    const [late, soon] = await makeTasks(page, workspaceId, list.listId, [
      { title: `Due on 11/11 ${run}`, dueDate: '2026-11-11' },
      { title: `Due on 15/11 ${run}`, dueDate: '2026-11-15' },
      { title: `No due date ${run}` },
    ]);
    if (late === undefined || soon === undefined) throw new Error('task missing');

    const applyOverdue = async (expectedToday: string): Promise<void> => {
      await page.goto(`/lists/${list.listId}`);
      await expect(taskRows(page)).toHaveCount(3);
      const read = page.waitForRequest((sent) => sent.method() === 'GET' && isTasksReadUrl(list.listId, sent.url()));
      await page.getByRole('button', { name: /^Advanced/ }).click();
      const root = filterGroup(page, 0);
      await setCondition(page, root, 1, 'Due date', 'is overdue');
      await filterDialog(page).getByRole('button', { name: 'Apply filter' }).click();
      const sent = await read;
      const params = new URL(sent.url()).searchParams;
      expect(params.get('today')).toBe(expectedToday);
      expect(params.get('filter')).toContain('"overdue"');
    };

    await applyOverdue('2026-11-11');
    await expect(taskRows(page)).toHaveCount(0);

    await call(page, 'PATCH', '/me', { timezone: 'Europe/Lisbon' });
    await applyOverdue('2026-11-12');
    await expect(taskRows(page)).toHaveCount(1);
    await expect(taskRows(page).getByRole('button', { name: late.title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: soon.title, exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(taskRows(page)).toHaveCount(3);
    expect(idOf(await call(page, 'GET', '/me'), 'user', 'timezone')).toBe('Europe/Lisbon');
  } finally {
    await call(page, 'PATCH', '/me', { timezone: 'America/Sao_Paulo' });
  }
});
