import { expect, test } from '@playwright/test';

import { addTasks, createList, signIn, taskPanel, uniqueName } from './helpers.ts';

test('[e2e:search-and-palette] "Search" and the command palette find the task by title, with the fields the API delivers', async ({ page }) => {
  const title = uniqueName('Finding');
  await signIn(page);
  await createList(page, uniqueName('Smoke search'));
  await addTasks(page, [title]);

  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Search/ }).click();
  await page.getByPlaceholder('Title, description, or ref, such as TASK-118').fill(title);
  const result = page.getByRole('region', { name: 'Results' });
  await expect(result.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Search filters' })).toBeVisible();
  await expect(result.getByRole('button', { name: 'Load more results' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Command palette' }).click();
  await page.getByPlaceholder('Search for a task, ref, list, or action').fill(title);
  await page.getByRole('option').filter({ has: page.getByText(title, { exact: true }) }).click();
  await expect(taskPanel(page).getByRole('heading', { name: title, level: 2 })).toBeVisible();
});

test('[e2e:palette-error] the palette warns that the search failed, keeps the lists and "Try again" shows the results when the API returns', async ({ page }) => {
  const token = uniqueName('Palette');
  const listName = `List ${token}`;
  const title = `Task ${token}`;
  await signIn(page);
  await createList(page, listName);
  await addTasks(page, [title]);

  const searchRoute = /\/api\/workspaces\/[^/]+\/search(\?|$)/;
  await page.route(searchRoute, (route) => route.abort());
  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByPlaceholder('Search for a task, ref, list, or action').fill(token);
  await expect(palette.getByRole('alert').getByText("Couldn't search tasks and docs.")).toBeVisible();
  await expect(palette.getByText('Nothing found')).toHaveCount(0);
  await expect(palette.getByRole('option', { name: new RegExp(listName) })).toBeVisible();

  await page.unroute(searchRoute);
  await palette.getByRole('option', { name: 'Try again' }).click();
  await expect(palette.getByRole('option').filter({ has: page.getByText(title, { exact: true }) })).toBeVisible();
  await expect(palette.getByRole('alert')).toHaveCount(0);
});
