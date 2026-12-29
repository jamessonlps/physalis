import { expect, test, type Page } from '@playwright/test';

import { addTasks, createList, signIn, taskPanel, uniqueName } from './helpers.ts';

async function openTask(page: Page, title: string) {
  await page.getByRole('button', { name: title, exact: true }).click();
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: title, level: 2 })).toBeVisible();
  return panel;
}

test('[e2e:comments] comments on a task created in the test, edits (shows "edited"), deletes with confirmation, reloads and the state holds; the timeline does not repeat the comment as an activity', async ({ page }) => {
  const run = uniqueName('com');
  const title = `Task ${run}`;
  const text = `First comment ${run}`;
  const edited = `Comment edited ${run}`;
  await signIn(page);
  await createList(page, `Smoke ${run}`);
  await addTasks(page, [title]);
  const panel = await openTask(page, title);
  const taskUrl = page.url();
  await expect(panel.getByRole('heading', { name: 'Comments and activity', level: 3 })).toBeVisible();

  const sent = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/comments'));
  await panel.getByRole('textbox', { name: 'Write a comment' }).fill(text);
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  expect((await sent).status()).toBe(201);
  const comment = panel.getByRole('article', { name: 'Comment by You' });
  await expect(comment.getByText(text, { exact: true })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Write a comment' })).toHaveValue('');

  await comment.getByRole('button', { name: 'Comment actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const edit = panel.getByRole('textbox', { name: 'Edit comment' });
  await edit.fill(edited);
  const patched = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url().includes('/comments/'));
  await panel.getByRole('button', { name: 'Save comment' }).click();
  expect((await patched).status()).toBe(200);
  await expect(comment.getByText(edited, { exact: true })).toBeVisible();
  await expect(comment.getByText('edited', { exact: true })).toBeVisible();

  await page.goto(taskUrl);
  const reloaded = taskPanel(page);
  await expect(reloaded.getByRole('article', { name: 'Comment by You' }).getByText(edited, { exact: true })).toBeVisible();
  await expect(reloaded.getByRole('article', { name: 'Comment by You' }).getByText('edited', { exact: true })).toBeVisible();
  await reloaded.getByRole('tab', { name: 'Activity' }).click();
  await expect(reloaded.getByText('created the task')).toBeVisible();
  await expect(reloaded.locator('[data-slot="comment-thread"] ol > li')).toHaveCount(1);
  await reloaded.getByRole('tab', { name: 'All' }).click();

  await reloaded.getByRole('article', { name: 'Comment by You' }).getByRole('button', { name: 'Comment actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/comments/'));
  await page.getByRole('button', { name: 'Delete comment', exact: true }).click();
  expect((await deleted).status()).toBe(200);
  await expect(page.getByText('Comment deleted')).toBeVisible();
  await expect(reloaded.getByRole('article', { name: 'Comment by You' })).toHaveCount(0);
  await page.goto(taskUrl);
  await expect(taskPanel(page).getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(taskPanel(page).getByRole('article', { name: 'Comment by You' })).toHaveCount(0);
  await expect(taskPanel(page).getByText(edited)).toHaveCount(0);
});

test('[e2e:comments-ref] typing TASK- suggests the sibling task of the same list, picking inserts the ref and the sent comment shows the ref as a chip', async ({ page }) => {
  const run = uniqueName('ref');
  const title = `Main ${run}`;
  const sibling = `Sibling ${run}`;
  await signIn(page);
  await createList(page, `Smoke ${run}`);
  await addTasks(page, [title, sibling]);
  const panel = await openTask(page, title);

  const field = panel.getByRole('textbox', { name: 'Write a comment' });
  await field.fill('Depends on TASK-');
  const option = page.getByRole('listbox', { name: 'Suggested tasks' }).getByRole('option').filter({ hasText: sibling });
  await expect(option).toBeVisible();
  const ref = /TASK-\d+/.exec(await option.innerText())?.[0];
  if (ref === undefined) throw new Error('the suggestion does not show the ref');
  await option.click();
  await expect(field).toHaveValue(new RegExp(`^Depends on ${ref} $`));

  const sent = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/comments'));
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  expect((await sent).status()).toBe(201);
  const comment = panel.getByRole('article', { name: 'Comment by You' });
  await expect(comment.locator('[data-slot="ref-chip"]', { hasText: ref })).toBeVisible();
});
