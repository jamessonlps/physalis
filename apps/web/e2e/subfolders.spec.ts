import { expect, test, type Page } from '@playwright/test';

import { signIn, uniqueName } from './helpers.ts';

async function openMenu(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
}

async function createFolder(page: Page, parent: string, name: string): Promise<void> {
  await openMenu(page, parent);
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill(name);
  await page.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('button', { name: `Actions for ${name}`, exact: true })).toBeAttached();
}

test('[e2e:subfolders] creates a folder, a subfolder and a list through the sidebar, the list page shows the whole path and the fourth level has no "New folder"', async ({ page }) => {
  const space = uniqueName('Space of the subfolders');
  const levels = [uniqueName('Clients'), uniqueName('Active'), uniqueName('Acme'), uniqueName('Contracts')];
  const list = uniqueName('Renewals');
  await signIn(page);

  await page.getByRole('button', { name: 'New space' }).click();
  await page.getByRole('textbox', { name: 'Space name' }).fill(space);
  await page.getByRole('button', { name: 'Create space' }).click();
  await expect(page.getByRole('button', { name: `Actions for ${space}`, exact: true })).toBeAttached();

  let parent = space;
  for (const level of levels) {
    await createFolder(page, parent, level);
    parent = level;
  }

  const bottom = levels[3] ?? '';
  await openMenu(page, bottom);
  await expect(page.getByRole('menuitem', { name: 'New list' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'New folder' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'New list' }).click();
  await page.getByRole('textbox', { name: 'List name' }).fill(list);
  await page.getByRole('button', { name: 'Create list' }).click();

  await expect(page.getByRole('heading', { name: list, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/lists\/[0-9a-f-]{36}/);
  const path = page.getByRole('navigation', { name: 'Location' }).first();
  for (const name of [space, ...levels]) await expect(path).toContainText(name);

  await page.keyboard.press('Escape');
  await openMenu(page, levels[2] ?? '');
  await expect(page.getByRole('menuitem', { name: 'New folder' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.getByRole('heading', { name: list, level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(list) }).first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Location' }).first()).toContainText(bottom);
});
