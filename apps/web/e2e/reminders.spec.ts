import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  addDaysIso,
  addReminderAt,
  call,
  formatDate,
  makeList,
  makeTask,
  numberAt,
  refocus,
  todayIso,
  workspaceOf,
  type MadeTask,
} from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

async function openPanel(page: Page, listId: string, ref: string): Promise<Locator> {
  await page.goto(`/lists/${listId}?task=${ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible();
  return panel;
}

async function unreadOf(page: Page, workspaceId: string): Promise<number> {
  return numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/notifications/unread-count`), 'unread');
}

function bell(page: Page): Locator {
  return page.getByRole('banner').getByRole('link', { name: /^Notifications/ });
}

function bellName(unread: number): string {
  return unread > 0 ? `Notifications: ${String(unread)} unread` : 'Notifications';
}

async function eventually(page: Page, check: () => Promise<void>, timeout = 40_000): Promise<void> {
  await expect(async () => {
    await refocus(page);
    await check();
  }).toPass({ timeout });
}

async function ensureUnreadBaseline(page: Page, workspaceId: string, listId: string): Promise<void> {
  if ((await unreadOf(page, workspaceId)) > 0) return;
  const prep = await makeTask(page, workspaceId, listId, { title: uniqueName('Bell setup') });
  await addReminderAt(page, workspaceId, prep, new Date(Date.now() + 4000));
  await expect.poll(() => unreadOf(page, workspaceId), { timeout: 40_000 }).toBeGreaterThan(0);
}

test('[e2e:reminder-in-panel] a reminder in the past is refused on the screen with no call; schedules for tomorrow at 09:00, shows the state and removes it', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'reminder');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Reminder task') });
  const tomorrow = formatDate(addDaysIso(todayIso(), 1));
  const trigger = `On ${tomorrow} at 9:00 AM`;
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/tasks\/[^/]+\/reminders$/.test(request.url())) posts.push(request.url());
  });

  const panel = await openPanel(page, list.listId, task.ref);
  await expect(panel.getByRole('heading', { name: 'Reminders', level: 3 })).toBeVisible();
  await expect(panel.getByText('No reminders. Ask to be reminded before the due date or at a date and time.')).toBeVisible();
  await panel.getByRole('button', { name: 'Add reminder' }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'At a date and time' }).click();
  await form.getByRole('textbox', { name: 'Time' }).fill('00:00');

  await expect(form.getByText('That time has passed. Pick a moment in the future.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Add reminder' })).toBeDisabled();
  expect(posts).toEqual([]);

  await form.getByRole('button', { name: /^Reminder date:/ }).click();
  await page.getByRole('button', { name: /^Tomorrow/ }).click();
  await form.getByRole('textbox', { name: 'Time' }).fill('09:00');
  await expect(form.getByText(/^You'll be reminded on /)).toBeVisible();
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/reminders$/.test(response.url()));
  await form.getByRole('button', { name: 'Add reminder' }).click();
  expect((await created).status()).toBe(201);
  await expect(page.getByText('Reminder scheduled', { exact: true })).toBeVisible();
  const row = panel.locator('[data-slot="reminder-list"] li');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(trigger);
  await expect(row).toContainText('Scheduled');
  await expect(row).toContainText(`Reminds you on ${tomorrow} at 9:00 AM.`);
  await expect(panel.locator('[data-slot="comment-thread"] ol > li').filter({ hasText: 'scheduled a reminder' })).toHaveCount(1);

  const removed = page.waitForResponse((response) => response.request().method() === 'DELETE' && /\/reminders\/[^/]+$/.test(response.url()));
  await panel.getByRole('button', { name: `Remove the reminder: ${trigger}`, exact: true }).click();
  expect((await removed).status()).toBe(200);
  await expect(panel.locator('[data-slot="reminder-list"]')).toHaveCount(0);
  await expect(panel.getByText('No reminders.', { exact: false })).toBeVisible();
  const reloaded = await openPanel(page, list.listId, task.ref);
  await expect(reloaded.locator('[data-slot="reminder-list"]')).toHaveCount(0);
  expect(posts).toHaveLength(1);
});

test('[e2e:reminder-and-notification] two reminders fire through the worker, the bell goes up to N0 + 2, "Mark as read" and opening the task bring the count down to N0', async ({ page }) => {
  test.slow();
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'reminder fires');
  await ensureUnreadBaseline(page, workspaceId, list.listId);
  const task: MadeTask = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task that reminds') });
  const n0 = await unreadOf(page, workspaceId);
  const at = Date.now() + 5000;
  await addReminderAt(page, workspaceId, task, new Date(at));
  await addReminderAt(page, workspaceId, task, new Date(at + 1000));

  const panel = await openPanel(page, list.listId, task.ref);
  const reminders = panel.locator('[data-slot="reminder-list"] li');
  await expect(reminders).toHaveCount(2);
  await eventually(page, async () => {
    await expect(reminders.filter({ hasText: 'Sent' })).toHaveCount(2);
  });
  await expect(reminders.first()).toContainText('Reminded you on ');

  await eventually(page, async () => {
    await expect(bell(page)).toHaveAccessibleName(bellName(n0 + 2));
  });
  expect(await unreadOf(page, workspaceId)).toBe(n0 + 2);

  await page.getByRole('banner').getByRole('link', { name: /^Notifications/ }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  const lines = page.getByRole('list', { name: 'Fired reminders' }).getByRole('listitem').filter({ hasText: task.title });
  await expect(lines).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) {
    await expect(lines.nth(index)).toContainText('Reminder sent');
    await expect(lines.nth(index)).toContainText('Unread');
    await expect(lines.nth(index)).not.toContainText('Recovered');
  }

  const marked = page.waitForResponse((response) => response.request().method() === 'POST' && /\/notifications\/[^/]+\/read$/.test(response.url()));
  await lines.nth(0).getByRole('button', { name: 'Mark as read' }).click();
  const markedResponse = await marked;
  expect(markedResponse.status()).toBe(200);
  expect(numberAt(await markedResponse.json(), 'marked')).toBe(1);
  await expect(bell(page)).toHaveAccessibleName(bellName(n0 + 1));
  await expect(page.getByRole('list', { name: 'Fired reminders' }).getByRole('button', { name: 'Mark as read' }).first()).toBeVisible();

  const taskRead = page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/[^/]+\/notifications\/read$/.test(response.url()));
  await page.getByRole('list', { name: 'Fired reminders' }).getByRole('listitem').filter({ hasText: task.title }).filter({ hasText: 'Unread' }).getByRole('button', { name: task.title }).click();
  const taskReadResponse = await taskRead;
  expect(taskReadResponse.status()).toBe(200);
  expect(numberAt(await taskReadResponse.json(), 'marked')).toBe(1);
  await expect(page).toHaveURL(new RegExp(`task=${task.ref}$`));

  await expect.poll(() => unreadOf(page, workspaceId)).toBe(n0);
  await page.goto('/notifications');
  await expect(bell(page)).toHaveAccessibleName(bellName(n0));
  const again = page.getByRole('list', { name: 'Fired reminders' }).getByRole('listitem').filter({ hasText: task.title });
  await expect(again).toHaveCount(2);
  await expect(again.getByRole('button', { name: 'Mark as read' })).toHaveCount(0);
});
