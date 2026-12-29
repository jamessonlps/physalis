import { expect, test, type Page } from '@playwright/test';

import { addTasks, createList, signIn, statusRegion, taskPanel, uniqueName } from './helpers.ts';

async function createTagInSettings(page: Page, name: string): Promise<void> {
  await page.getByRole('textbox', { name: 'New tag' }).fill(name);
  await page.getByRole('button', { name: 'Create tag' }).click();
  await expect(page.getByRole('textbox', { name: `Name of tag ${name}`, exact: true })).toBeVisible();
}

test('[e2e:tags] creates the tag in "Settings", applies it in the panel (the activity shows it), sees the chip on the List and the Board, filters the List, renames and deletes', async ({ page }) => {
  const run = uniqueName('etq');
  const tagged = `With tag ${run}`;
  const plain = `No tag ${run}`;
  const tagName = `back ${run}`;
  const renamed = `server ${run}`;
  await signIn(page);

  await page.goto('/settings/tags');
  await expect(page.getByRole('heading', { name: 'Tags', level: 1 })).toBeVisible();
  await createTagInSettings(page, tagName);

  await createList(page, `Smoke ${run}`);
  const listUrl = page.url();
  await addTasks(page, [tagged, plain]);
  await page.getByRole('button', { name: tagged, exact: true }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: tagged, level: 2 })).toBeVisible();
  await panel.locator('dt', { hasText: 'Tags' }).locator('xpath=following-sibling::dd').getByRole('button').click();
  await page.getByRole('option', { name: tagName }).click();
  await page.keyboard.press('Escape');

  await expect(panel.getByText('added tag')).toBeVisible();
  await expect(panel.getByText(tagName, { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.goto(listUrl);
  const todo = statusRegion(page, 'To do');
  await expect(todo.getByRole('button', { name: tagged, exact: true })).toBeVisible();
  await expect(todo.getByText(tagName, { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.getByRole('button', { name: /^Filter( \d+)?$/ }).click();
  const filtered = page.waitForResponse((response) => response.request().method() === 'GET' && response.url().includes('/tasks?') && response.url().includes('tag='));
  await page.getByRole('checkbox', { name: tagName }).click();
  expect((await filtered).status()).toBe(200);
  await page.keyboard.press('Escape');
  await expect(todo.getByRole('button', { name: plain, exact: true })).toHaveCount(0);
  await expect(todo.getByRole('button', { name: tagged, exact: true })).toBeVisible();

  await page.goto(`${listUrl}/board`);
  await expect(statusRegion(page, 'To do').getByText(tagName, { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.goto('/settings/tags');
  const nameField = page.getByRole('textbox', { name: `Name of tag ${tagName}`, exact: true });
  await nameField.fill(renamed);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Tag renamed')).toBeVisible();
  await expect(page.getByRole('textbox', { name: `Name of tag ${renamed}`, exact: true })).toBeVisible();
  await page.goto(listUrl);
  await expect(statusRegion(page, 'To do').getByText(renamed, { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await page.goto('/settings/tags');
  await page.getByRole('button', { name: `Delete the tag ${renamed}`, exact: true }).click();
  await page.getByRole('button', { name: 'Delete tag', exact: true }).click();
  await expect(page.getByText('Tag deleted')).toBeVisible();
  await expect(page.getByRole('textbox', { name: `Name of tag ${renamed}`, exact: true })).toHaveCount(0);
  await page.goto(listUrl);
  await expect(statusRegion(page, 'To do').getByRole('button', { name: tagged, exact: true })).toBeVisible();
  await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
  await page.goto(`${listUrl}/board`);
  await expect(statusRegion(page, 'To do').getByRole('button', { name: /^TASK-\d+: / })).toHaveCount(2);
  await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
});

test('[e2e:duplicate-tag] the second tab creates the name the first one just created: the notice appears and nothing is created', async ({ context, page }) => {
  const name = uniqueName('dup');
  await signIn(page);
  await page.goto('/settings/tags');
  await expect(page.getByRole('heading', { name: 'Tags', level: 1 })).toBeVisible();

  const second = await context.newPage();
  await second.goto('/settings/tags');
  await expect(second.getByRole('heading', { name: 'Tags', level: 1 })).toBeVisible();
  await createTagInSettings(page, name);

  await second.getByRole('textbox', { name: 'New tag' }).fill(name.toUpperCase());
  const refused = second.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/tags'));
  await second.getByRole('button', { name: 'Create tag' }).click();
  expect((await refused).status()).toBe(422);
  await expect(second.getByText("The tag wasn't saved")).toBeVisible();
  await expect(second.getByText('A tag with this name already exists. Nothing was changed.')).toBeVisible();

  await second.reload();
  await expect(second.getByRole('textbox', { name: `Name of tag ${name}`, exact: true })).toBeVisible();
  await expect(second.getByRole('textbox', { name: new RegExp(`^Name of tag ${name}$`, 'i') })).toHaveCount(1);
});
