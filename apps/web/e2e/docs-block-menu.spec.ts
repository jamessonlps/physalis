import { expect, test } from '@playwright/test';

import {
  Api,
  blockMenuOption,
  blockMenuSearch,
  createDoc,
  createListWithTask,
  docContent,
  expectSaved,
  openDocEditor,
  openNewParagraph,
  signIn,
} from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

test('[e2e:slash-menu-transform] "/" in an empty doc opens the grouped menu; "tit 2" and Enter turn the block into a heading 2, and the saved text starts with ##', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Block menu') });
  const editor = await openDocEditor(page, doc.ref, doc.title);

  await editor.click();
  await page.keyboard.type('/');
  const search = blockMenuSearch(page);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await expect(page.locator('[cmdk-group-heading]')).toHaveText(['Text', 'Lists', 'Insert']);
  await expect(editor.locator('[data-slate-string="true"]')).toHaveCount(0);

  await page.keyboard.type('tit 2');
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(blockMenuOption(page, 'Heading 2')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  await expect(editor.locator('h3')).toHaveCount(1);
  await expect(editor).toBeFocused();

  await page.keyboard.type('Quarter decisions');
  await expect(editor.locator('h3')).toHaveText('Quarter decisions');
  await expectSaved(page);
  await expect.poll(async () => await docContent(api, doc.ref)).toMatch(/^## Quarter decisions/);
  const content = await docContent(api, doc.ref);
  expect(content).not.toContain('/');
  expect(content).not.toContain('tit 2');
});

test('[e2e:slash-menu-plain-text] "and/or" and "https://" do not open the menu; "/" and "/xyz" with Esc stay as text, and the saved text is what was typed', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Slash in the text'), contentMd: 'Beginning' });
  const editor = await openDocEditor(page, doc.ref, doc.title);
  const search = blockMenuSearch(page);

  await openNewParagraph(page, editor);
  await page.keyboard.type('and/or');
  await expect(editor.locator('p').last()).toHaveText('and/or');
  await expect(search).toBeHidden();
  await openNewParagraph(page, editor);
  await page.keyboard.type('https://example.com');
  await expect(editor.locator('p').last()).toHaveText('https://example.com');
  await expect(search).toBeHidden();

  await openNewParagraph(page, editor);
  await page.keyboard.type('/');
  await expect(search).toBeVisible();
  await expect(editor.locator('p').last()).toHaveText('');
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(editor.locator('p').last()).toHaveText('/');
  await expect(editor).toBeFocused();

  await openNewParagraph(page, editor);
  await page.keyboard.type('/');
  await expect(search).toBeVisible();
  await page.keyboard.type('xyz');
  await expect(page.getByText('No blocks found.', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(editor.locator('p').last()).toHaveText('/xyz');
  await expect(editor).toBeFocused();

  await openNewParagraph(page, editor);
  await page.keyboard.type('/qwe');
  await expect(page.getByText('No blocks found.', { exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(search).toBeHidden();
  await page.keyboard.type('end');
  await expect(editor.locator('p').last()).toHaveText('/qwe end');

  await expectSaved(page);
  await expect.poll(async () => await docContent(api, doc.ref)).toContain('/qwe end');
  const content = await docContent(api, doc.ref);
  const lines = content.split('\n').filter((line) => line.trim() !== '');
  expect(lines.map((line) => line.replace(/\\/g, ''))).toEqual(['Beginning', 'and/or', 'https://example.com', '/', '/xyz', '/qwe end']);
});

test('[e2e:slash-menu-insert] the "Insert block" button opens the same menu: Divider, Mention and Table', async ({ page }) => {
  test.setTimeout(150_000);
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await signIn(page);
  const api = new Api(page.request);
  const { task } = await createListWithTask(api, 'insert');
  const taskTitle = `Review contract ${suffix}`;
  const renamed = await api.patch(await api.ws(`/tasks/${task.id}`), { expectedRevision: task.revision, changes: { title: taskTitle } });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  const doc = await createDoc(api, { title: uniqueName('Insert block'), contentMd: 'Beginning' });
  const editor = await openDocEditor(page, doc.ref, doc.title);
  const search = blockMenuSearch(page);
  const insert = page.getByRole('button', { name: 'Insert block', exact: true });

  await openNewParagraph(page, editor);
  await insert.click();
  await expect(search).toBeVisible();
  await expect(page.locator('[cmdk-group-heading]')).toHaveText(['Text', 'Lists', 'Insert']);
  await blockMenuOption(page, 'Divider').click();
  await expect(search).toBeHidden();
  await expect(editor.locator('hr')).toHaveCount(1);
  await expect(editor).toBeFocused();
  await page.keyboard.type('After the divider ');
  await expect(editor.locator('hr').locator('xpath=ancestor::div[@data-slate-node="element"][1]/following-sibling::p[1]')).toHaveText('After the divider');

  await insert.click();
  await expect(search).toBeVisible();
  await blockMenuOption(page, 'Mention').click();
  await expect(search).toBeHidden();
  const mentionSearch = page.getByPlaceholder('Search tasks or docs');
  await expect(mentionSearch).toBeVisible();
  await mentionSearch.fill(suffix);
  const taskOption = page.getByRole('option').filter({ hasText: taskTitle });
  await expect(taskOption).toContainText(task.ref);
  await taskOption.click();
  await expect(editor.locator(`[data-mention-ref="${task.ref}"]`)).toBeVisible();
  await expect(mentionSearch).toBeHidden();
  await expect(editor.locator('[data-slate-string="true"]').filter({ hasText: '/' })).toHaveCount(0);

  await openNewParagraph(page, editor);
  await insert.click();
  await expect(search).toBeVisible();
  await blockMenuOption(page, 'Table').click();
  await expect(search).toBeHidden();
  await expect(editor.locator('table')).toHaveCount(1);
  await expect(editor.locator('table tr')).toHaveCount(3);
  await expect(editor.locator('table th')).toHaveCount(3);
  await expect(editor.locator('table td')).toHaveCount(6);

  await expectSaved(page);
  await expect.poll(async () => await docContent(api, doc.ref)).toContain(task.ref);
  const content = await docContent(api, doc.ref);
  expect(content).toMatch(/(---|\*\*\*)\s+After the divider/);
  expect(content).toContain(task.ref);
  expect(content).not.toContain(suffix);
  expect(content.indexOf('Beginning')).toBeLessThan(content.search(/---|\*\*\*/));
});
