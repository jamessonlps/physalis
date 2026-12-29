import { expect, test } from '@playwright/test';

import { escapeRegExp, makeList, viewTabs, workspaceOf } from './fields-and-views-kit.ts';
import { createList, signIn, uniqueName } from './helpers.ts';

test('[e2e:list-opens-on-board] a list opened from the sidebar opens the Board; the "List" tab opens the List; and the old address "/lists/<id>" still opens the List', async ({ page }) => {
  await signIn(page);
  const list = await makeList(page, await workspaceOf(page), 'default-board');
  await page.reload();

  await page
    .getByRole('navigation', { name: 'Spaces' })
    .getByRole('link', { name: new RegExp(`^${escapeRegExp(list.name)}( \\d+)?$`) })
    .click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}/board$`));
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();
  const tabs = viewTabs(page);
  await expect(tabs.getByRole('link', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(tabs.getByRole('link', { name: 'List', exact: true })).not.toHaveAttribute('aria-current', 'page');
  const names = (await tabs.getByRole('link').allInnerTexts()).map((name) => name.trim());
  expect(names.slice(0, 2)).toEqual(['Board', 'List']);

  await tabs.getByRole('link', { name: 'List', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}$`));
  await expect(tabs.getByRole('link', { name: 'List', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(tabs.getByRole('link', { name: 'Board', exact: true })).not.toHaveAttribute('aria-current', 'page');

  const created = uniqueName('New list');
  await createList(page, created, 'board');
  await expect(page).toHaveURL(/\/lists\/[0-9a-f-]{36}\/board$/);
  await expect(viewTabs(page).getByRole('link', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page');

  await page.goto(`/lists/${list.listId}`);
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}$`));
  await expect(viewTabs(page).getByRole('link', { name: 'List', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('[e2e:description-uses-width] in "Settings > Golden set", in a 1600 px window, the header description takes up at least 90% of the page container’s width', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page);
  await page.goto('/settings/golden-set');

  await expect(page.getByRole('heading', { name: 'Golden set', level: 1 })).toBeVisible();
  const description = page.getByText('Answers you rate as bad in the chat show up here');
  await expect(description).toBeVisible();
  const descriptionBox = await description.boundingBox();
  const pageBox = await page.locator('[data-slot="page"]').boundingBox();
  if (!descriptionBox || !pageBox) throw new Error('the description or the page container did not appear');

  expect(descriptionBox.width / pageBox.width).toBeGreaterThanOrEqual(0.9);
  expect(descriptionBox.height).toBeGreaterThan(30);

  await page.goto('/settings/ai');
  const paragraph = page.getByText('Cloud sends the content to the provider.');
  await expect(paragraph).toBeVisible();
  const paragraphBox = await paragraph.boundingBox();
  const iaPageBox = await page.locator('[data-slot="page"]').boundingBox();
  if (!paragraphBox || !iaPageBox) throw new Error('the paragraph or the page container did not appear');
  expect(iaPageBox.width).toBeGreaterThan(1000);
  expect(paragraphBox.width / iaPageBox.width).toBeGreaterThanOrEqual(0.9);
});
