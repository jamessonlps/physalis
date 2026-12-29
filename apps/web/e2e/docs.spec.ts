import { expect, test, type Page } from '@playwright/test';

import { expectEmptyEditor, signIn } from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

function openRef(page: Page): string {
  const ref = new URL(page.url()).pathname.split('/').pop();
  if (ref === undefined || !/^DOC-\d+$/.test(ref)) throw new Error(`the address is not a doc's: ${page.url()}`);
  return ref;
}

async function renameOpenDoc(page: Page, title: string): Promise<void> {
  await page.getByRole('heading', { level: 1 }).getByRole('button').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(title);
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && /\/docs\/DOC-\d+$/.test(response.url()));
  await page.keyboard.press('Enter');
  expect((await saved).status()).toBe(200);
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
}

async function createDocInProduct(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Actions for Product' }).click();
  await page.getByRole('menuitem', { name: 'New doc' }).click();
  await expect(page).toHaveURL(/\/docs\/DOC-\d+$/);
  await expect(page.getByRole('heading', { name: 'Untitled', level: 1 })).toBeVisible();
  return openRef(page);
}

test('[e2e:docs-list-open] creates two docs through the space menu, sees "Docs" in the sidebar with both below the space, opens through the list and through the address with a reload, and a ref that does not exist is not found', async ({ page }) => {
  const run = uniqueName('doc');
  const first = `First ${run}`;
  const second = `Second ${run}`;
  await signIn(page);
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });

  await expect(sidebar.getByRole('link', { name: /^Docs/ })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: /^Imports/ })).toBeVisible();

  const firstRef = await createDocInProduct(page);
  await expectEmptyEditor(page, 'Untitled');
  await expect(page.getByRole('link', { name: 'Import from Obsidian' })).toHaveCount(0);
  await renameOpenDoc(page, first);
  const secondRef = await createDocInProduct(page);
  expect(secondRef).not.toBe(firstRef);
  await renameOpenDoc(page, second);

  await expect(sidebar.getByRole('link', { name: first, exact: true })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: second, exact: true })).toBeVisible();

  await sidebar.getByRole('link', { name: /^Docs/ }).click();
  await expect(page.getByRole('heading', { name: 'All docs', level: 1 })).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: second, exact: true })).toBeVisible();
  await main.getByRole('link', { name: first, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${firstRef}$`));
  await expect(page.getByRole('heading', { name: first, level: 1 })).toBeVisible();

  await page.goto(`/docs/${secondRef}`);
  await expect(page.getByRole('heading', { name: second, level: 1 })).toBeVisible();
  await expectEmptyEditor(page, second);
  await expect(page.getByRole('link', { name: 'Import from Obsidian' })).toHaveCount(0);

  await page.goto('/docs/DOC-999999');
  await expect(page.getByText("This doc isn't available", { exact: true })).toBeVisible();
  await page.goto('/docs/nothing-here');
  await expect(page.getByText("This doc isn't available", { exact: true })).toBeVisible();
});

test('[e2e:docs-rename] renames through the doc screen’s title, reloads, and the new name holds on the screen, in the list and in the sidebar', async ({ page }) => {
  const run = uniqueName('ren');
  const renamed = `Renamed ${run}`;
  await signIn(page);

  await createDocInProduct(page);
  await renameOpenDoc(page, renamed);
  const ref = openRef(page);

  await page.reload();
  await expect(page.getByRole('heading', { name: renamed, level: 1 })).toBeVisible();
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  await expect(sidebar.getByRole('link', { name: renamed, exact: true })).toBeVisible();

  await page.goto('/docs');
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: renamed, exact: true })).toBeVisible();
  await main.getByRole('link', { name: renamed, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${ref}$`));
});
