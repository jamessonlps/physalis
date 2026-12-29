import { expect, test, type Page } from '@playwright/test';

import { addReminderAt, call, listAt, makeList, makeTask, numberAt, refocus, workspaceOf } from './fields-and-views-kit.ts';
import { signIn, uniqueName } from './helpers.ts';

async function unreadOf(page: Page, workspaceId: string): Promise<number> {
  return numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/notifications/unread-count`), 'unread');
}

const isNotificationsPage = (response: { request: () => { method: () => string }; url: () => string }): boolean =>
  response.request().method() === 'GET' && /\/notifications\?/.test(response.url());

test('[e2e:notifications-load-more] 22 reminders: the screen paginates 20 at a time and "Mark all as read" zeroes the bell using the server’s count', async ({ page }) => {
  test.slow();
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'many notifications');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task with 22 reminders') });
  const n0 = await unreadOf(page, workspaceId);

  const at = new Date(Date.now() + 8000);
  for (let start = 0; start < 22; start += 6) {
    await Promise.all(Array.from({ length: Math.min(6, 22 - start) }, () => addReminderAt(page, workspaceId, task, at)));
  }

  await expect.poll(() => unreadOf(page, workspaceId), { timeout: 90_000, intervals: [1000] }).toBe(n0 + 22);

  const firstPage = page.waitForResponse(isNotificationsPage);
  await page.goto('/notifications');
  const first = await firstPage;
  expect(first.url()).toContain('limit=20');
  expect(listAt(await first.json(), 'items')).toHaveLength(20);
  const lines = page.getByRole('list', { name: 'Fired reminders' }).getByRole('listitem').filter({ hasText: task.title });
  await expect(lines).toHaveCount(20);
  const more = page.getByRole('button', { name: 'Load more notifications' });
  await expect(more).toBeVisible();

  const secondPage = page.waitForResponse((response) => isNotificationsPage(response) && response.url().includes('cursor='));
  await more.click();
  expect((await secondPage).status()).toBe(200);
  await expect(lines).toHaveCount(22);

  const readAll = page.waitForResponse((response) => response.request().method() === 'POST' && /\/notifications\/read-all$/.test(response.url()));
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  expect((await readAll).status()).toBe(200);
  await expect(page.getByText('All read', { exact: true })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
  await expect(lines.getByRole('button', { name: 'Mark as read' })).toHaveCount(0);
  await refocus(page);
  expect(await unreadOf(page, workspaceId)).toBe(0);
});
