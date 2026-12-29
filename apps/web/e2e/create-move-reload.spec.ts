import { expect, test, type Locator, type Page } from '@playwright/test';

import { settledBox } from './drag-kit.ts';
import { addTasks, createList, signIn, statusRegion, uniqueName } from './helpers.ts';

async function drag(page: Page, source: Locator, target: Locator, targetY: 'center' | 'top'): Promise<void> {
  const from = await settledBox(page, source);
  const to = await settledBox(page, target);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, targetY === 'center' ? to.y + to.height / 2 : to.y + 4, { steps: 15 });
  await page.mouse.up();
}

function reorderResponse(page: Page) {
  return page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/reorder$/.test(response.url()));
}

function boardTitles(column: Locator): Promise<string[]> {
  return column.getByRole('paragraph').allTextContents();
}

function listTitles(group: Locator, run: string): Promise<string[]> {
  return group.getByRole('button', { name: run }).allTextContents();
}

test('[e2e:create-move-reload] creates tasks, moves them on the board between columns and within a column, and the order and status survive a reload', async ({ page }) => {
  const run = uniqueName('board');
  const [a, b, c] = [`Alfa ${run}`, `Beta ${run}`, `Gama ${run}`] as const;
  await signIn(page);
  await createList(page, `Smoke ${run}`);

  await addTasks(page, [a, b, c]);
  await expect(page.getByText('3 open tasks')).toBeVisible();
  await expect.poll(() => listTitles(statusRegion(page, 'To do'), run)).toEqual([a, b, c]);

  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const todo = statusRegion(page, 'To do');
  const doing = statusRegion(page, 'In progress');
  await expect(todo.getByRole('button', { name: /^TASK-\d+: / })).toHaveCount(3);
  expect(await boardTitles(todo)).toEqual([a, b, c]);

  let saved = reorderResponse(page);
  await drag(page, todo.getByRole('button', { name: new RegExp(`: ${a}$`) }), doing, 'center');
  expect((await saved).status()).toBe(200);
  await expect.poll(() => boardTitles(doing)).toEqual([a]);
  expect(await boardTitles(todo)).toEqual([b, c]);

  saved = reorderResponse(page);
  await drag(page, todo.getByRole('button', { name: new RegExp(`: ${c}$`) }), todo.getByRole('button', { name: new RegExp(`: ${b}$`) }), 'top');
  expect((await saved).status()).toBe(200);
  await expect.poll(() => boardTitles(todo)).toEqual([c, b]);

  await page.reload();
  await expect(statusRegion(page, 'To do').getByRole('button', { name: /^TASK-\d+: / })).toHaveCount(2);
  expect(await boardTitles(statusRegion(page, 'To do'))).toEqual([c, b]);
  expect(await boardTitles(statusRegion(page, 'In progress'))).toEqual([a]);

  await page.getByRole('link', { name: 'List', exact: true }).click();
  await expect(statusRegion(page, 'In progress').getByRole('button', { name: a, exact: true })).toBeVisible();
  expect(await listTitles(statusRegion(page, 'To do'), run)).toEqual([c, b]);
  expect(await listTitles(statusRegion(page, 'In progress'), run)).toEqual([a]);
});
