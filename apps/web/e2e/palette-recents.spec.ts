import { expect, test, type Locator, type Page } from '@playwright/test';

import { escapeRegExp, makeList, makeTask, makeTasks, workspaceOf } from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

async function openPalette(page: Page): Promise<Locator> {
  await page.getByRole('banner').getByRole('button', { name: 'Command palette' }).click();
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
}

async function openFromSidebar(page: Page, listName: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Spaces' }).getByRole('link', { name: new RegExp(`^${escapeRegExp(listName)}( \\d+)?$`) }).click();
  await expect(page.getByRole('heading', { name: listName, level: 1 })).toBeVisible();
}

test('[e2e:palette-recent] the palette, with an empty field, shows "Recent" (list before task), keeps it across reloads, does not repeat, keeps at most 6 and picking one opens the item', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'recent');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Recent task') });

  await page.goto(`/tasks/${task.ref}`);
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^My work/ }).click();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await openFromSidebar(page, list.name);

  let palette = await openPalette(page);
  let recents = palette.getByRole('group', { name: 'Recent' }).getByRole('option');
  await expect(recents).toHaveCount(2);
  await expect(recents.nth(0)).toContainText(list.name);
  await expect(recents.nth(1)).toContainText(task.ref);
  await expect(recents.nth(1)).toContainText(task.title);
  await expect(recents.nth(1)).toContainText(list.name);

  await closePalette(page);
  await page.reload();
  palette = await openPalette(page);
  recents = palette.getByRole('group', { name: 'Recent' }).getByRole('option');
  await expect(recents).toHaveCount(2);
  await expect(recents.nth(0)).toContainText(list.name);
  await expect(recents.nth(1)).toContainText(task.title);

  await recents.nth(1).click();
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`task=${task.ref}$`));
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();

  palette = await openPalette(page);
  recents = palette.getByRole('group', { name: 'Recent' }).getByRole('option');
  await expect(recents).toHaveCount(2);
  await expect(recents.nth(0)).toContainText(task.ref);
  await closePalette(page);
  const others = await makeTasks(page, workspaceId, list.listId, Array.from({ length: 6 }, (_, index) => ({ title: `Other ${String(index + 1)} ${uniqueName('r')}` })));
  for (const other of others) {
    await page.goto(`/tasks/${other.ref}`);
    await expect(taskPanel(page).getByRole('heading', { name: other.title, level: 2 })).toBeVisible();
  }
  palette = await openPalette(page);
  recents = palette.getByRole('group', { name: 'Recent' }).getByRole('option');
  await expect(recents).toHaveCount(6);
  const texts = await recents.allInnerTexts();
  expect(new Set(texts).size).toBe(6);
  const newestFirst = [...others].reverse();
  const [newest, ...older] = newestFirst;
  if (newest === undefined) throw new Error('tasks missing');
  await expect(recents.nth(0)).toContainText(newest.ref);
  await expect(recents.nth(1)).toContainText(list.name);
  for (const [index, other] of older.slice(0, 4).entries()) await expect(recents.nth(index + 2)).toContainText(other.ref);
  await expect(recents.filter({ hasText: task.ref })).toHaveCount(0);
  const oldest = others[0];
  if (oldest === undefined) throw new Error('tasks missing');
  await expect(recents.filter({ hasText: oldest.ref })).toHaveCount(0);
  await closePalette(page);

  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  palette = await openPalette(page);
  await expect(palette.getByRole('group', { name: 'Recent' })).toHaveCount(0);
  await expect(palette.getByPlaceholder('Search for a task, ref, list, or action')).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});
