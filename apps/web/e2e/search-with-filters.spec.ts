import { expect, test, type Page } from '@playwright/test';

import { addTasks, createList, statusRegion, uniqueName } from './helpers.ts';
import { signIn } from './ai-and-search-kit.ts';

async function addTaskIn(page: Page, status: string, title: string): Promise<void> {
  await statusRegion(page, status).getByRole('button', { name: 'Add task' }).click();
  const field = page.getByRole('textbox', { name: /^New task in / });
  await field.fill(title);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(field).toBeHidden();
}

test('[e2e:search-with-filters] in API mode the filter bar appears and each filter (list, status and period) changes the result, with the filters in the URL', async ({ page }) => {
  const run = uniqueName('filters');
  const [home, work] = [`Home ${run}`, `Work ${run}`] as const;
  const [alfa, beta, gama] = [`Alfa ${run}`, `Beta ${run}`, `Gama ${run}`] as const;
  await signIn(page);
  await createList(page, home);
  await addTasks(page, [alfa]);
  await addTaskIn(page, 'In progress', beta);
  await createList(page, work);
  await addTasks(page, [gama]);

  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Search/ }).click();
  await page.getByPlaceholder('Title, description, or ref, such as TASK-118').fill(run);
  const results = page.getByRole('region', { name: 'Results' });
  const row = (title: string) => results.getByRole('button', { name: title, exact: true });
  const bar = page.getByRole('group', { name: 'Search filters' });
  await expect(bar).toBeVisible();
  for (const title of [alfa, beta, gama]) await expect(row(title)).toBeVisible();

  await bar.getByRole('button', { name: /^Lists:/ }).click();
  await page.getByRole('option', { name: new RegExp(`^${home}`) }).click();
  await page.keyboard.press('Escape');
  await expect(row(alfa)).toBeVisible();
  await expect(row(beta)).toBeVisible();
  await expect(row(gama)).toBeHidden();
  await expect(page).toHaveURL(/[?&]lists=/);
  await bar.getByRole('button', { name: /^Lists:/ }).click();
  await page.getByRole('option', { name: new RegExp(`^${work}`) }).click();
  await page.keyboard.press('Escape');
  await expect(row(gama)).toBeVisible();
  await expect(row(alfa)).toBeVisible();
  await bar.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page).not.toHaveURL(/lists=/);

  await bar.getByRole('button', { name: /^Status:/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Active' }).click();
  await page.keyboard.press('Escape');
  await expect(row(beta)).toBeVisible();
  await expect(row(alfa)).toBeHidden();
  await expect(row(gama)).toBeHidden();
  await expect(page).toHaveURL(/[?&]status=active/);
  await bar.getByRole('button', { name: 'Clear filters' }).click();
  for (const title of [alfa, beta, gama]) await expect(row(title)).toBeVisible();

  await bar.getByRole('combobox', { name: 'Changed in' }).click();
  await page.getByRole('option', { name: 'Today' }).click();
  await expect(page).toHaveURL(/[?&]period=today/);
  for (const title of [alfa, beta, gama]) await expect(row(title)).toBeVisible();

  await page.goto(`/search?q=${encodeURIComponent(run)}&period=custom&from=2020-01-01&to=2020-01-02`);
  await expect(page.getByText(`No results for "${run}"`)).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Clear filters' }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByText(`No results for "${run}"`)).toBeVisible();

  await bar.getByRole('button', { name: 'Clear filters' }).click();
  for (const title of [alfa, beta, gama]) await expect(row(title)).toBeVisible();
});
