import { expect, test, type Locator, type Page } from '@playwright/test';

import { Api, createDoc, cutCollabSends, docContent, docEditor, docStatus, expectSaved, openDocEditor, signIn, type CreatedDoc } from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

const FIRST = 'First paragraph of the doc.';
const MIDDLE = 'Paragraph in the middle, which is going to be deleted.';
const LAST = 'Third paragraph of the doc.';
const CONTENT = `${FIRST}\n\n${MIDDLE}\n\n${LAST}`;

function sidebarLink(page: Page, title: string): Locator {
  return page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: title, exact: true });
}

async function deleteMiddle(page: Page, editor: Locator): Promise<void> {
  const middle = editor.getByText(MIDDLE, { exact: true });
  const box = await middle.boundingBox();
  if (box === null) throw new Error('the middle paragraph is not on screen');
  await middle.click({ position: { x: box.width - 1, y: box.height / 2 } });
  for (let index = 0; index <= MIDDLE.length; index += 1) await page.keyboard.press('Backspace');
  await expect(editor).not.toContainText(MIDDLE);
  await expect(editor).toContainText(FIRST);
  await expect(editor).toContainText(LAST);
  await expect(editor.locator('p')).toHaveCount(2);
}

async function twoDocs(api: Api, prefix: string): Promise<{ doc: CreatedDoc; other: CreatedDoc }> {
  const doc = await createDoc(api, { title: uniqueName(prefix), contentMd: CONTENT });
  const other = await createDoc(api, { title: uniqueName(`${prefix} other`), contentMd: 'Another doc.' });
  return { doc, other };
}

async function leaveTo(page: Page, other: CreatedDoc): Promise<void> {
  await sidebarLink(page, other.title).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${other.ref}$`));
  await expect(page.getByRole('heading', { name: other.title, exact: true })).toBeVisible();
}

async function backTo(page: Page, doc: CreatedDoc): Promise<Locator> {
  await sidebarLink(page, doc.title).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${doc.ref}$`));
  const editor = docEditor(page, doc.title);
  await expect(editor).toContainText(FIRST);
  await expect(editor).toContainText(LAST);
  await expect(editor).not.toContainText(MIDDLE);
  return editor;
}

test('[e2e:doc-delete-leave-and-return] deleting a paragraph and leaving the doc at once, without waiting for "Saved": on returning, on reloading and in the API the paragraph is not there', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const { doc, other } = await twoDocs(api, 'Leaves and comes back');

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText(MIDDLE);
  await deleteMiddle(page, editor);

  await leaveTo(page, other);

  await backTo(page, doc);

  await page.reload();
  const reloaded = docEditor(page, doc.title);
  await expect(reloaded).toContainText(LAST);
  await expect(reloaded).not.toContainText(MIDDLE);

  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).not.toContain(MIDDLE);
  const content = await docContent(api, doc.ref);
  expect(content).toContain(FIRST);
  expect(content).toContain(LAST);
});

test('[e2e:doc-stuck-edit-leave-and-return] with sends cut off (dead socket), deleting and leaving the doc does not lose the edit: the session waits, reconnects and saves', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const { doc, other } = await twoDocs(api, 'Stuck Editing');
  const network = await cutCollabSends(page);
  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expectSaved(page);

  network.cut();
  await deleteMiddle(page, editor);
  await expect(docStatus(page)).toHaveText('Synced, saving…');

  await leaveTo(page, other);
  expect(await docContent(api, doc.ref)).toContain(MIDDLE);

  await network.restore();
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 20_000 }).not.toContain(MIDDLE);

  await backTo(page, doc);
  const content = await docContent(api, doc.ref);
  expect(content).toContain(FIRST);
  expect(content).toContain(LAST);
  expect(content).not.toContain(MIDDLE);
});

test('[e2e:doc-close-tab-with-edit] closing the tab with the edit stuck shows the browser warning; after "Saved", reloading does not warn', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Close tab'), contentMd: CONTENT });
  const network = await cutCollabSends(page);
  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expectSaved(page);

  network.cut();
  await deleteMiddle(page, editor);
  const dialog = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const shown = await dialog;
  expect(shown.type()).toBe('beforeunload');
  await shown.dismiss();
  await expect(editor).not.toContainText(MIDDLE);

  await network.restore();
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).not.toContain(MIDDLE);

  const dialogs: string[] = [];
  page.on('dialog', (next) => {
    dialogs.push(next.type());
    void next.accept();
  });
  await page.reload();
  const reloaded = docEditor(page, doc.title);
  await expect(reloaded).toContainText(LAST);
  await expect(reloaded).not.toContainText(MIDDLE);
  expect(dialogs).toEqual([]);
});
