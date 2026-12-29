import { expect, test, type Page, type Response } from '@playwright/test';

import {
  answers,
  api,
  askInChat,
  chatPanel,
  createArea,
  escapeRegExp,
  lastAnswerDone,
  listAt,
  openChat,
  signIn,
  textAt,
  workspaceOf,
} from './ai-and-search-kit.ts';

async function profileTimeZone(page: Page): Promise<string> {
  return textAt(await api(page, 'GET', '/me'), 'user', 'timezone');
}

function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function dayAfter(iso: string): string {
  const next = new Date(`${iso}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function shortDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function weekdayOf(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

const isAccept = (response: Response) => response.request().method() === 'POST' && /\/proposals\/[0-9a-f-]{36}\/accept$/.test(response.url());

test('[e2e:brain-knows-the-date] "what day is it today?" shows the "Checked the date and time" pill and today’s date in the profile time zone', async ({ page }) => {
  await signIn(page);
  const timeZone = await profileTimeZone(page);
  const before = todayIn(timeZone);
  await page.goto('/');
  await openChat(page);
  await askInChat(page, 'what day is it today?');
  const answer = await lastAnswerDone(page);
  const after = todayIn(timeZone);

  await expect(answer.getByText('Checked the date and time')).toBeVisible();
  const days = [...new Set([before, after])].map((iso) => `Today is ${escapeRegExp(weekdayOf(iso))}, ${escapeRegExp(shortDate(iso))}\\.`);
  await expect(answer).toContainText(new RegExp(days.join('|')));
});

test('[e2e:brain-relative-deadline] with a list open, "create tasks: Call the bank tomorrow" proposes the task with tomorrow’s due date in the open list, and creating it puts it in that list with the due date', async ({ page }) => {
  await signIn(page);
  const ws = await workspaceOf(page);
  const timeZone = await profileTimeZone(page);
  const area = await createArea(page, ws.id, 'deadline');
  const tomorrowBefore = dayAfter(todayIn(timeZone));

  await page.goto(`/lists/${area.listId}`);
  await expect(page.getByRole('heading', { name: area.listName, level: 1 })).toBeVisible();
  await openChat(page);
  await askInChat(page, 'create tasks: Call the bank tomorrow');
  const answer = await lastAnswerDone(page);
  const tomorrowAfter = dayAfter(todayIn(timeZone));

  await expect(answer.getByText('Viewed the open page')).toBeVisible();
  await expect(answer.getByText('Calculated 1 date')).toBeVisible();
  await expect(answer.getByText(/^Proposed tasks ·/)).toBeVisible();

  const card = chatPanel(page).getByRole('region', { name: 'Proposed tasks' });
  await expect(card).toBeVisible();
  const tasks = card.getByRole('list', { name: 'Tasks in the proposal' }).getByRole('listitem');
  await expect(tasks).toHaveCount(1);
  await expect(tasks.first().getByText('Call the bank', { exact: true })).toBeVisible();
  const dates = [...new Set([tomorrowBefore, tomorrowAfter])].map((iso) => escapeRegExp(shortDate(iso)));
  await expect(tasks.first()).toContainText(new RegExp(dates.join('|')));
  await expect(card.getByRole('combobox', { name: /^List/ })).toContainText(area.listName);
  expect(await answers(page).count()).toBe(1);

  const decided = page.waitForResponse(isAccept);
  await card.getByRole('button', { name: 'Create 1 task' }).click();
  const response = await decided;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ listId: area.listId, taskIndexes: [0] });
  await expect(card.getByText(`Created 1 task in ${area.listName}`)).toBeVisible();

  const items = listAt(await api(page, 'GET', `/workspaces/${ws.id}/lists/${area.listId}/tasks?limit=50`), 'items');
  expect(items.map((item) => textAt(item, 'title'))).toEqual(['Call the bank']);
  expect([tomorrowBefore, tomorrowAfter]).toContain(textAt(items[0], 'dueDate'));
  await expect(page.getByRole('main').getByText('Call the bank', { exact: true })).toBeVisible();
});
