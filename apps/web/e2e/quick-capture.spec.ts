import { expect, test, type Page, type Response } from '@playwright/test';

import { call, groupRegion, listAt, makeList, numberAt, panelProperty, rowOf, valueAt, workspaceOf } from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

function dialogOf(page: Page) {
  return page.getByRole('dialog', { name: 'Quick capture' });
}

const isTaskCreate = (response: Response): boolean =>
  response.request().method() === 'POST' && /\/api\/workspaces\/[^/]+\/tasks$/.test(response.url());

test('[e2e:quick-capture] the C key and ?capture=1 open the capture (inside a field C only types) and create the task in the chosen list with an explicit Normal priority', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'capture');
  const title = uniqueName('Jot down');
  await page.goto(`/lists/${list.listId}`);
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();

  await page.keyboard.press('c');
  await expect(dialogOf(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialogOf(page)).toBeHidden();

  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.click();
  await page.keyboard.press('c');
  await expect(search).toHaveValue('c');
  await expect(dialogOf(page)).toHaveCount(0);
  await search.fill('');
  await search.blur();

  await page.goto(`/lists/${list.listId}?capture=1`);
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();

  await expect(dialog.getByRole('combobox', { name: `List: ${list.name}` })).toBeVisible();
  await expect(dialog.getByRole('combobox').filter({ hasText: 'Normal' })).toHaveCount(1);
  await dialog.getByRole('textbox', { name: 'Title' }).fill(title);
  const created = page.waitForResponse(isTaskCreate);
  await dialog.getByRole('button', { name: 'Create task' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const sent: unknown = response.request().postDataJSON();
  expect(valueAt(sent, 'priority')).toBe('normal');
  expect(valueAt(sent, 'listId')).toBe(list.listId);
  expect(valueAt(sent, 'dueDate')).toBeUndefined();
  const ref = String(valueAt(await response.json(), 'ref'));
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Task created', { exact: true })).toBeVisible();
  await expect(page.getByText(`${ref} ${title}`)).toBeVisible();

  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`task=${ref}$`));
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(panelProperty(panel, 'Priority')).toContainText('Normal');

  await page.goto(`/lists/${list.listId}`);
  await expect(groupRegion(page, 'To do').locator('[data-slot="task-row"]').filter({ hasText: title })).toHaveCount(1);
  await expect(rowOf(page, title).getByRole('button', { name: 'Priority: Normal', exact: true })).toBeVisible();
  const tasks = listAt(await call(page, 'GET', `/workspaces/${workspaceId}/lists/${list.listId}/tasks?limit=50`), 'items');
  expect(tasks).toHaveLength(1);
  expect(numberAt(tasks[0], 'revision')).toBeGreaterThanOrEqual(1);
});

test('[e2e:quick-capture-late-lists] a title typed before the lists arrive stays when they do, and the list on the screen comes chosen', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'slow capture');
  const title = uniqueName('Before the lists');
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/workspaces/*/hierarchy*', async (route) => {
    await released;
    await route.fallback();
  });

  await page.goto(`/lists/${list.listId}?capture=1`);
  const dialog = dialogOf(page);
  const field = dialog.getByRole('textbox', { name: 'Title' });
  await field.fill(title);
  await expect(dialog.getByRole('combobox', { name: `List: ${list.name}` })).toHaveCount(0);

  release();
  await expect(dialog.getByRole('combobox', { name: `List: ${list.name}` })).toBeVisible();
  await expect(field).toHaveValue(title);
});

test('[e2e:quick-capture-error] a capture that fails stays open with what was written and says what happened (404 and 403); without the interception it creates a single task', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'capture error');
  const title = uniqueName('Capture with failure');
  const traceId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  let mode: 'not-found' | 'forbidden' | 'pass' = 'not-found';
  await page.route('**/api/workspaces/*/tasks', async (route) => {
    if (route.request().method() !== 'POST' || mode === 'pass') {
      await route.fallback();
      return;
    }
    if (mode === 'not-found') {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        json: { error: { code: 'not_found', message: "The list doesn't exist.", traceId, details: { resource: 'list' } } },
      });
      return;
    }
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      json: { error: { code: 'forbidden', message: 'No permission.', traceId } },
    });
  });

  await page.goto(`/lists/${list.listId}?capture=1`);
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Title' }).fill(title);

  const submit = dialog.getByRole('button', { name: 'Create task' });
  await submit.click();
  await expect(dialog.getByText("The task wasn't created")).toBeVisible();
  await expect(dialog.getByText('The chosen list no longer exists. Nothing was created; choose another list.')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue(title);
  await expect(page.getByText('Task created', { exact: true })).toHaveCount(0);

  mode = 'forbidden';
  await submit.click();
  await expect(dialog.getByText(`Nothing was saved. Try again. Trace ID: ${traceId}`)).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue(title);

  mode = 'pass';
  await page.unroute('**/api/workspaces/*/tasks');
  const created = page.waitForResponse(isTaskCreate);
  await submit.click();
  expect((await created).status()).toBe(201);
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Task created', { exact: true })).toBeVisible();
  const tasks = listAt(await call(page, 'GET', `/workspaces/${workspaceId}/lists/${list.listId}/tasks?limit=50`), 'items');
  expect(tasks.filter((item) => valueAt(item, 'title') === title)).toHaveLength(1);
  expect(tasks).toHaveLength(1);
});
