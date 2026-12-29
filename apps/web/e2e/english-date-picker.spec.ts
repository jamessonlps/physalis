import { expect, test } from '@playwright/test';

import { api, createArea, createTask, textAt, token, workspaceOf } from './ai-and-search-kit.ts';
import { panelProperty, todayIso } from './fields-and-views-kit.ts';
import { signIn } from './helpers.ts';

test.use({ locale: 'en-US' });

test('[e2e:english-date-picker] the date picker in English reads month/day: "03/04" saves March 4, never April 3', async ({ page }) => {
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'date');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Date task ${token()}` });
  const year = todayIso().slice(0, 4);

  await page.goto(`/lists/${area.listId}?task=${task.ref}`);
  const panel = page.getByRole('complementary', { name: 'Task panel', exact: true });
  await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  const due = panelProperty(panel, 'Due date');
  await due.click();

  const field = page.getByRole('textbox', { name: 'Due date', exact: true });
  await expect(field).toHaveAttribute('placeholder', 'mm/dd/yyyy');
  for (const shortcut of [/^Today/, /^Tomorrow/, /^Next week/]) await expect(page.getByRole('button', { name: shortcut })).toBeVisible();
  await expect(page.getByRole('button', { name: 'No date', exact: true })).toBeVisible();

  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && /\/tasks\/[^/]+$/.test(new URL(response.url()).pathname));
  await field.fill('03/04');
  await field.press('Enter');
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ changes: { dueDate: `${year}-03-04` } });

  await expect(due).toContainText(`Mar 4, ${year}`);
  expect(textAt(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${task.ref}`), 'dueDate')).toBe(`${year}-03-04`);
});
