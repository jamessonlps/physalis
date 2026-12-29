import { expect, test, type Locator, type Page, type Response } from '@playwright/test';

import { addTasks, createList, signIn, statusRegion, taskPanel, uniqueName } from './helpers.ts';

function written(page: Page, method: string, part: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === method && response.url().includes(part));
}

async function openTask(page: Page, title: string) {
  await page.getByRole('button', { name: title, exact: true }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  return panel;
}

async function addChecklist(page: Page, name: string) {
  const panel = taskPanel(page);
  await panel.getByRole('button', { name: 'Add checklist' }).click();
  const created = written(page, 'POST', '/checklists');
  await panel.getByRole('textbox', { name: 'New checklist name' }).fill(name);
  await page.keyboard.press('Enter');
  expect((await created).status()).toBe(201);
  const section = panel.getByRole('region', { name: `Checklist ${name}` });
  await expect(section).toBeVisible();
  return section;
}

async function addItem(page: Page, section: Locator, text: string) {
  const added = written(page, 'POST', '/items');
  await section.getByRole('textbox', { name: 'New item' }).fill(text);
  await page.keyboard.press('Enter');
  expect((await added).status()).toBe(201);
  await expect(section.getByText(text, { exact: true })).toBeVisible();
}

test('[e2e:checklists] creates a checklist, adds two items, ticks one (1/2 in the panel and on the List row), renames an item, reorders by keyboard, deletes an item and the checklist; the activity and the reload confirm it', async ({ page }) => {
  const run = uniqueName('chk');
  const title = `Task ${run}`;
  const name = `Review ${run}`;
  await signIn(page);
  await createList(page, `Smoke ${run}`);
  await addTasks(page, [title]);
  const panel = await openTask(page, title);
  const taskUrl = page.url();
  const todo = statusRegion(page, 'To do');
  await expect(panel.getByRole('heading', { name: 'Checklists', level: 3 })).toBeVisible();

  const section = await addChecklist(page, name);
  await addItem(page, section, 'first');
  await addItem(page, section, 'second');
  await expect(section.getByText('0/2', { exact: true })).toBeVisible();
  await expect(todo.getByTitle('0 of 2 checklist items checked')).toBeVisible();

  const marked = written(page, 'PATCH', '/items/');
  await section.getByRole('checkbox', { name: 'Check first' }).click();
  expect((await marked).status()).toBe(200);
  await expect(section.getByText('1/2', { exact: true })).toBeVisible();
  await expect(panel.getByText('1 of 2 items checked', { exact: true })).toBeVisible();
  await expect(todo.getByTitle('1 of 2 checklist items checked')).toBeVisible();

  await section.getByText('second', { exact: true }).click();
  const renamed = written(page, 'PATCH', '/items/');
  await section.getByRole('textbox', { name: 'Rename item second' }).fill('second edited');
  await page.keyboard.press('Enter');
  expect((await renamed).status()).toBe(200);
  await expect(section.getByText('second edited', { exact: true })).toBeVisible();

  const reordered = written(page, 'PUT', '/items/order');
  const handle = section.getByRole('button', { name: 'Move item first' });
  await handle.focus();
  await page.keyboard.press('Space');
  await expect(handle).toHaveAttribute('aria-pressed', 'true');
  await expect(section.getByRole('status')).toHaveText('first is in position 1 of 2.');
  await page.keyboard.press('ArrowDown');
  await expect(section.getByRole('status')).toHaveText('first is in position 2 of 2.');
  await page.keyboard.press('Space');
  expect((await reordered).status()).toBe(200);
  await expect(section.getByRole('listitem')).toHaveText([/second edited/, /first/]);

  await panel.getByRole('tab', { name: 'Activity' }).click();
  await expect(panel.getByText(`You created the checklist: ${name}`, { exact: true })).toBeVisible();
  await expect(panel.getByText(`You added an item to checklist ${name}: first`, { exact: true })).toBeVisible();
  await panel.getByRole('tab', { name: 'All' }).click();

  await page.goto(taskUrl);
  const reloaded = taskPanel(page);
  const reloadedSection = reloaded.getByRole('region', { name: `Checklist ${name}` });
  await expect(reloadedSection.getByRole('listitem')).toHaveText([/second edited/, /first/]);
  await expect(reloadedSection.getByRole('checkbox', { name: 'Uncheck first' })).toBeChecked();
  await expect(reloadedSection.getByText('1/2', { exact: true })).toBeVisible();

  const removedItem = written(page, 'DELETE', '/items/');
  await reloadedSection.getByRole('button', { name: `Delete item second edited from ${name}` }).click();
  expect((await removedItem).status()).toBe(200);
  await expect(reloadedSection.getByText('second edited', { exact: true })).toHaveCount(0);
  await expect(statusRegion(page, 'To do').getByTitle('1 of 1 checklist item checked')).toBeVisible();
  await reloadedSection.getByRole('button', { name: `Delete checklist ${name}` }).click();
  const removed = written(page, 'DELETE', '/checklists/');
  await page.getByRole('button', { name: 'Delete checklist', exact: true }).click();
  expect((await removed).status()).toBe(200);
  await expect(reloaded.getByRole('region', { name: `Checklist ${name}` })).toHaveCount(0);
  await expect(statusRegion(page, 'To do').getByTitle(/checklist items? checked$/)).toHaveCount(0);

  await page.goto(taskUrl);
  await expect(taskPanel(page).getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(taskPanel(page).getByRole('region', { name: `Checklist ${name}` })).toHaveCount(0);
});

test('[e2e:checklist-failure-on-tick] with the item PATCH refused, the item shows as ticked right away, goes back to unticked and the error notice appears; without the failure, ticking persists', async ({ page }) => {
  const run = uniqueName('chf');
  const title = `Task ${run}`;
  const name = `List ${run}`;
  await signIn(page);
  await createList(page, `Smoke ${run}`);
  await addTasks(page, [title]);
  await openTask(page, title);
  const taskUrl = page.url();
  const section = await addChecklist(page, name);
  await addItem(page, section, 'check');

  const refuse = Promise.withResolvers<undefined>();
  await page.route('**/api/workspaces/*/checklists/*/items/*', async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    await refuse.promise;
    await route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'forbidden', message: 'Rejected in the test.', traceId: '0123456789abcdef0123456789abcdef' } }),
    });
  });
  await section.getByRole('checkbox', { name: 'Check check' }).click();
  await expect(section.getByRole('checkbox', { name: 'Uncheck check' })).toBeChecked();
  refuse.resolve(undefined);

  await expect(page.getByText("The item wasn't checked", { exact: true })).toBeVisible();
  await expect(section.getByRole('checkbox', { name: 'Check check' })).not.toBeChecked();

  await page.unroute('**/api/workspaces/*/checklists/*/items/*');
  const marked = written(page, 'PATCH', '/items/');
  await section.getByRole('checkbox', { name: 'Check check' }).click();
  expect((await marked).status()).toBe(200);
  await page.goto(taskUrl);
  await expect(taskPanel(page).getByRole('checkbox', { name: 'Uncheck check' })).toBeChecked();
});
