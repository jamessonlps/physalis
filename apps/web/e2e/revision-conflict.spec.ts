import { expect, test, type Page } from '@playwright/test';

import { addTasks, createList, renameTaskInPanel, signIn, taskPanel, uniqueName } from './helpers.ts';

const CONFLICT_TITLE = 'This task changed while you were editing';

function titleSaved(page: Page) {
  return page.waitForResponse((response) => response.request().method() === 'PATCH' && /\/tasks\/[^/]+$/.test(response.url()));
}

async function openTwoTabsAndConflict(page: Page, original: string, first: string, second: string): Promise<Page> {
  await signIn(page);
  await createList(page, uniqueName('Smoke conflict'));
  await addTasks(page, [original]);
  await page.getByRole('button', { name: original, exact: true }).click();
  await expect(taskPanel(page).getByRole('heading', { name: original, level: 2 })).toBeVisible();

  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(taskPanel(other).getByRole('heading', { name: original, level: 2 })).toBeVisible();

  const saved = titleSaved(page);
  await renameTaskInPanel(page, first);
  expect((await saved).status()).toBe(200);
  await expect(taskPanel(page).getByRole('heading', { name: first, level: 2 })).toBeVisible();

  await renameTaskInPanel(other, second);
  await expect(other.getByRole('alert').getByText(CONFLICT_TITLE)).toBeVisible();
  return other;
}

test('[e2e:revision-conflict] the second tab sees the conflict, the first one’s version stays valid and applying on top saves what it typed', async ({ page }) => {
  const original = uniqueName('Conflict');
  const [first, second] = [`${original} from tab 1`, `${original} from tab 2`] as const;
  const other = await openTwoTabsAndConflict(page, original, first, second);

  await expect(taskPanel(other).getByRole('heading', { name: first, level: 2 })).toBeVisible();
  await expect(other.getByRole('alert').getByText(/Your change to title wasn't saved/)).toBeVisible();
  await expect(other.getByRole('button', { name: 'Keep current version' })).toBeVisible();

  const saved = titleSaved(other);
  await other.getByRole('button', { name: 'Apply my change on top' }).click();
  expect((await saved).status()).toBe(200);
  await expect(other.getByRole('alert')).toBeHidden();
  await expect(taskPanel(other).getByRole('heading', { name: second, level: 2 })).toBeVisible();

  await other.reload();
  await expect(taskPanel(other).getByRole('heading', { name: second, level: 2 })).toBeVisible();
  await expect(taskPanel(other).getByText(`You changed title from ${original} to ${first}`)).toBeVisible();
  await expect(taskPanel(other).getByText(`You changed title from ${first} to ${second}`)).toBeVisible();

  await page.reload();
  await expect(taskPanel(page).getByRole('heading', { name: second, level: 2 })).toBeVisible();
});

test('[e2e:revision-conflict] keeping the current version discards what the second tab typed and saves nothing', async ({ page }) => {
  const original = uniqueName('Kept conflict');
  const [first, second] = [`${original} from tab 1`, `${original} from tab 2`] as const;
  const other = await openTwoTabsAndConflict(page, original, first, second);

  await other.getByRole('button', { name: 'Keep current version' }).click();
  await expect(other.getByRole('alert')).toBeHidden();
  await expect(taskPanel(other).getByRole('heading', { name: first, level: 2 })).toBeVisible();

  await other.reload();
  await expect(taskPanel(other).getByRole('heading', { name: first, level: 2 })).toBeVisible();
  await expect(taskPanel(other).getByText(second)).toHaveCount(0);
});
