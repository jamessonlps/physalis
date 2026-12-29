import { expect, test, type Locator, type Page } from '@playwright/test';

import { answers, askInChat, lastAnswerDone, openChat } from './ai-and-search-kit.ts';
import { Api, createDoc, docContent, docEditorUnderPanel, expectSaved, openDocEditor, openVersionHistory, signIn, versionEntry } from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

function docEditCard(page: Page): Locator {
  return answers(page).last().locator('[data-slot="chat-doc-edit"]');
}

const UNDO_PATH = /\/chat\/conversations\/[^/]+\/messages\/[^/]+\/doc-edits\/[^/]+\/undo$/;

test('[e2e:brain-revert-paragraph] the paragraph the Brain deleted comes back from the card, in a version "Undid Brain\'s edit"', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const api = new Api(page.request);
  const paragraph = 'Paragraph that the Brain deletes and returns.';
  const doc = await createDoc(api, {
    title: uniqueName('Brain undo doc'),
    contentMd: `Opening that stays.\n\n${paragraph}\n\nClosing that stays.`,
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText(paragraph);
  await openChat(page);
  await askInChat(page, `Delete "${paragraph}" in ${doc.ref}`);
  await lastAnswerDone(page);

  const card = docEditCard(page);
  await expect(card).toContainText(`Edited ${doc.ref}`);
  await expect(card).toHaveAttribute('data-state', 'applied', { timeout: 15_000 });
  await expect(card).toContainText('Edited');
  await expect(editor).not.toContainText(paragraph, { timeout: 15_000 });
  await expectSaved(page);

  const [undone] = await Promise.all([
    page.waitForResponse((reply) => reply.request().method() === 'POST' && UNDO_PATH.test(new URL(reply.url()).pathname) && reply.url().includes('/doc-edits/')),
    card.getByRole('button', { name: 'Undo', exact: true }).click(),
  ]);
  expect(undone.status()).toBe(200);
  await expect(editor).toContainText(paragraph, { timeout: 15_000 });
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain(paragraph);
  await expect(card).toHaveAttribute('data-state', 'undone', { timeout: 15_000 });
  await expect(card).toContainText('Undone');

  const panel = await openVersionHistory(page, doc.ref);
  await expect(versionEntry(panel, /Undid Brain's edit,/).first()).toBeVisible();
  await expect(docEditorUnderPanel(page, doc.title)).toContainText(paragraph);
});

test('[e2e:brain-revert-kept-passage] the passage the person changed after the Brain edit stays, the other comes back, and the card says so', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const api = new Api(page.request);
  const before = { c: 'Old sales target.', x: 'Fixed separator of the text.', d: 'Old due date for the delivery.' };
  const after = { c: 'New sales target.', d: 'New due date for the delivery.' };
  const typed = ' Revised by the person.';
  const doc = await createDoc(api, {
    title: uniqueName('Brain undo passage doc'),
    contentMd: `Opening of the plan.\n\n${before.c}\n\n${before.x}\n\n${before.d}\n\nClosing of the plan.`,
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText(before.d);
  await openChat(page);
  await askInChat(page, `Replace "${before.c}\n\n${before.x}\n\n${before.d}" with "${after.c}\n\n${before.x}\n\n${after.d}" in ${doc.ref}`);
  await lastAnswerDone(page);

  const card = docEditCard(page);
  await expect(card).toHaveAttribute('data-state', 'applied', { timeout: 15_000 });
  await expect(card).toContainText('Edited');
  await expect(editor).toContainText(after.d, { timeout: 15_000 });
  await expectSaved(page);

  const target = editor.getByText(after.d, { exact: true });
  const box = await target.boundingBox();
  if (box === null) throw new Error('the passage is not on screen');
  await target.click({ position: { x: box.width - 1, y: box.height / 2 } });
  await page.keyboard.press('End');
  await page.keyboard.type(typed);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain(`${after.d}${typed}`);
  await expectSaved(page);

  const [undone] = await Promise.all([
    page.waitForResponse((reply) => reply.request().method() === 'POST' && UNDO_PATH.test(new URL(reply.url()).pathname) && reply.url().includes('/doc-edits/')),
    card.getByRole('button', { name: 'Undo', exact: true }).click(),
  ]);
  expect(undone.status()).toBe(200);
  await expect(editor).toContainText(before.c, { timeout: 15_000 });
  await expect(editor).toContainText(`${after.d}${typed}`);
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain(before.c);
  const content = await docContent(api, doc.ref);
  expect(content).toContain(`${after.d}${typed}`);
  expect(content).not.toContain(after.c);
  await expect(card).toHaveAttribute('data-state', 'undone', { timeout: 15_000 });
  await expect(card).toContainText('1 passage changed later was left as is.');
});
