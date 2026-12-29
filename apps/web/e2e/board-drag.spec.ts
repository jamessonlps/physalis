import { expect, test, type Locator, type Page } from '@playwright/test';

import { holdWrite, twoFrames, watchSnapback } from './drag-kit.ts';
import { groupRegion, makeList, makeTask, workspaceOf } from './fields-and-views-kit.ts';
import { signIn, uniqueName } from './helpers.ts';

async function chooseGroup(page: Page, label: string): Promise<void> {
  await page.getByRole('button', { name: /^Group:/ }).click();
  await page.getByRole('radio', { name: label, exact: true }).click();
  await page.keyboard.press('Escape');
}

async function dragWithoutSnapback(
  page: Page,
  originColumn: Locator,
  targetColumn: Locator,
  title: string,
  writeUrlPattern: RegExp,
  writeMethod: 'POST' | 'PATCH',
): Promise<void> {
  const write = await holdWrite(page, writeUrlPattern, writeMethod);

  try {
    const sourceCard = originColumn.locator('[data-slot="board-card"]').filter({ hasText: title });
    const from = await sourceCard.boundingBox();
    const to = await targetColumn.boundingBox();
    if (from === null || to === null) throw new Error('the drag source or target column is not visible');

    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });

    await expect(targetColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
    await expect(originColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(0);

    await watchSnapback(originColumn, '[data-slot="board-card"]', title);

    const responsePromise = page.waitForResponse(
      (response) => response.request().method() === writeMethod && writeUrlPattern.test(response.url()),
    );

    await page.mouse.up();

    await twoFrames(page);

    await expect(targetColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
    await expect(originColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(0);
    await expect(originColumn).toHaveAttribute('data-snapback-count', '0');
    expect(write.seen()).toBe(true);

    write.release();
    const response = await responsePromise;
    expect(response.status()).toBe(200);

    await expect(targetColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
    await expect(originColumn.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(0);
    await expect(originColumn).toHaveAttribute('data-snapback-count', '0');
  } finally {
    await write.dispose();
  }
}

test('[e2e:board-drag-no-snapback] dropping a card on another column keeps it in the target column without snapping back to origin', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'board drag');
  const title = uniqueName('Card without return');
  await makeTask(page, workspaceId, list.listId, { title });

  await page.goto(`/lists/${list.listId}/board`);
  const todo = groupRegion(page, 'To do');
  const doing = groupRegion(page, 'In progress');
  await expect(todo.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);

  await dragWithoutSnapback(page, todo, doing, title, /\/tasks\/[^/]+\/reorder$/, 'POST');

  await page.reload();
  await expect(doing.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
  await expect(todo.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(0);
});

test('[e2e:board-drag-no-snapback] dropping a card in a bucket-grouped board keeps it in the target column without snapping back to origin', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'priority drag');
  const title = uniqueName('Card priority');
  await makeTask(page, workspaceId, list.listId, { title });

  await page.goto(`/lists/${list.listId}/board`);
  await expect(groupRegion(page, 'To do')).toBeVisible();
  await chooseGroup(page, 'Priority');

  const noPriority = groupRegion(page, 'No priority');
  const high = groupRegion(page, 'High');
  await expect(noPriority.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);

  await dragWithoutSnapback(page, noPriority, high, title, /\/tasks\/[^/]+$/, 'PATCH');

  await expect(high.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(1);
  await expect(noPriority.locator('[data-slot="board-card"]').filter({ hasText: title })).toHaveCount(0);
});
