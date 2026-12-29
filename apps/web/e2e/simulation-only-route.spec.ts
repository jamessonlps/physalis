import { expect, test } from '@playwright/test';

import { addTasks, createList, signIn, taskPanel, uniqueName } from './helpers.ts';

test('[e2e:simulation-only-route] in API mode, `/unexpected-error` gives not found and the "Simulate" button does not appear in the task panel', async ({ page }) => {
  const title = uniqueName('No simulation');
  await signIn(page);

  await page.goto('/unexpected-error');
  await expect(page.getByText('Page not found')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to My work', exact: true })).toBeVisible();

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('button', { name: 'Simulate prototype states' })).toHaveCount(0);

  await createList(page, uniqueName('No simulation'));
  await addTasks(page, [title]);
  await page.getByRole('button', { name: title, exact: true }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await panel.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move to another list' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Simulate/ })).toHaveCount(0);
});
