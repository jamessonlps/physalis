import { DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import { expect, test, type Page } from '@playwright/test';

import {
  Api,
  createDoc,
  createListWithTask,
  docContent,
  docEditor,
  docStatus,
  expectEmptyEditor,
  expectSaved,
  holdCollabReplies,
  numberAt,
  occurrences,
  openDocEditor,
  openNewParagraph,
  quietWindow,
  readDoc,
  textAt,
  trackConsoleErrors,
  trackWebSockets,
  typeAtEnd,
  watchDocStatus,
  signIn,
} from './docs-and-agents-helpers.ts';
import { taskPanel, uniqueName } from './helpers.ts';

const CURRENT_SCHEMA = `schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`;
const OUTDATED_SCHEMA = `schema=${String(DOC_EDITOR_SCHEMA_VERSION - 1)}`;

async function expectNoLockNotice(page: Page): Promise<void> {
  await expect(page.getByText('This tab is out of date')).toHaveCount(0);
  await expect(page.getByText("You don't have access to this doc")).toHaveCount(0);
}

test('[e2e:editor-open-and-save] the editor opens synced through /collab, shows "saving" and then "Saved at", the text reaches the API and survives a reload, and the empty doc opens with one paragraph', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Editor'), contentMd: 'Initial text.' });
  const blank = await createDoc(api, { title: uniqueName('Empty') });
  const created = await readDoc(api, doc.ref);
  const sockets = trackWebSockets(page);
  const consoleErrors = trackConsoleErrors(page);

  await page.goto(`/docs/${doc.ref}`);
  const editor = docEditor(page, doc.title);
  await expect(editor).toContainText('Initial text.');
  await expect(docStatus(page)).toHaveText(/^(Synced, saving…|Saved( at \d{1,2}:\d{2} [AP]M)?)$/);
  await expectNoLockNotice(page);
  expect(sockets.urls()).toHaveLength(1);
  const socket = new URL(sockets.urls()[0] ?? '');
  expect(socket.pathname).toBe('/collab');
  expect(socket.search).toBe(`?${CURRENT_SCHEMA}`);
  expect(socket.host).toBe(new URL(page.url()).host);

  await expectSaved(page);
  const seen = await watchDocStatus(page);
  await typeAtEnd(page, editor, 'Written in the editor');
  await expect(editor).toContainText('Written in the editor');
  await expectSaved(page);
  const sequence = await seen();
  expect(sequence.at(-1)).toMatch(/^Saved at \d{1,2}:\d{2}\s[AP]M$/);
  const lastSaving = sequence.lastIndexOf('Synced, saving…');
  expect(lastSaving, `states seen: ${sequence.join(' > ')}`).toBeGreaterThanOrEqual(1);
  expect(sequence.slice(lastSaving + 1).every((state) => state.startsWith('Saved'))).toBe(true);

  await expect.poll(async () => occurrences(await docContent(api, doc.ref), 'Written in the editor')).toBe(1);
  const saved = await readDoc(api, doc.ref);
  const content = textAt(saved.body, 'contentMd');
  expect(occurrences(content, 'Initial text.')).toBe(1);
  expect(numberAt(saved.body, 'revision')).toBeGreaterThan(numberAt(created.body, 'revision'));
  expect(textAt(saved.body, 'updatedAt')).not.toBe(textAt(created.body, 'updatedAt'));

  await page.reload();
  const reloaded = docEditor(page, doc.title);
  await expect(reloaded).toContainText('Initial text.');
  await expect(reloaded).toContainText('Written in the editor');
  expect(occurrences((await reloaded.textContent()) ?? '', 'Written in the editor')).toBe(1);
  expect(sockets.open()).toHaveLength(1);

  await page.goto(`/docs/${blank.ref}`);
  await expectEmptyEditor(page, blank.title);
  await expect(page.getByText('Blank doc', { exact: true })).toHaveCount(0);
  await expect(docStatus(page)).toHaveText(/^(Synced, saving…|Saved( at \d{1,2}:\d{2} [AP]M)?)$/);
  await expectNoLockNotice(page);
  expect(sockets.open()).toHaveLength(1);
  expect(consoleErrors()).toEqual([]);
});

test('[e2e:editor-old-schema] a tab with an old schema is refused: it warns that it is outdated, opens no editor or reconnection loop, and the button reloads the page', async ({ page }) => {
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Old'), contentMd: 'Doc text.' });
  const before = await readDoc(api, doc.ref);

  await page.addInitScript(
    ({ current, outdated }) => {
      const Native = window.WebSocket;
      class OutdatedSchemaSocket extends Native {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(String(url).replace(current, outdated), protocols);
        }
      }
      window.WebSocket = OutdatedSchemaSocket;
    },
    { current: CURRENT_SCHEMA, outdated: OUTDATED_SCHEMA },
  );
  const sockets = trackWebSockets(page);

  await page.goto(`/docs/${doc.ref}`);
  await expect(page.getByText('This tab is out of date', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
  await expect(page.getByText('Doc text.', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: doc.title })).toHaveCount(0);
  expect(sockets.urls()).toHaveLength(1);
  expect(sockets.urls()[0]).toMatch(new RegExp(`/collab\\?${OUTDATED_SCHEMA}$`));
  await quietWindow(page, 4000);
  expect(sockets.urls()).toHaveLength(1);
  await expect(page.getByText('This tab is out of date', { exact: true })).toBeVisible();

  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Reload the page' }).click()]);
  await expect(page.getByText('This tab is out of date', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: doc.title })).toHaveCount(0);
  await quietWindow(page, 4000);
  expect(sockets.urls()).toHaveLength(2);

  const after = await readDoc(api, doc.ref);
  expect(numberAt(after.body, 'revision')).toBe(numberAt(before.body, 'revision'));
  expect(textAt(after.body, 'contentMd')).toBe('Doc text.');
});

test('[e2e:editor-mention-and-chip] @ finds a task (server search) and a doc (client filter, accent- and case-insensitive), the chips go into the text as refs and open the task panel and the other doc', async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await signIn(page);
  const api = new Api(page.request);
  const { task } = await createListWithTask(api, 'mention');
  const taskTitle = `Pay bill ${suffix}`;
  const renamed = await api.patch(await api.ws(`/tasks/${task.id}`), { expectedRevision: task.revision, changes: { title: taskTitle } });
  expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
  const other = await createDoc(api, { title: `Café menu ${suffix}`, contentMd: 'Recipes of the week.' });
  const main = await createDoc(api, { title: uniqueName('Mentions'), contentMd: 'Mentions:' });
  const sockets = trackWebSockets(page);

  const editor = await openDocEditor(page, main.ref, main.title);
  await expect(editor).toContainText('Mentions:');
  await openNewParagraph(page, editor);
  await expectSaved(page);
  await page.keyboard.type('@');
  const search = page.getByPlaceholder('Search tasks or docs');
  await expect(search).toBeVisible();

  const groups = page.locator('[cmdk-group-heading]');
  await expect(groups.filter({ hasText: 'Docs' })).toHaveCount(1);
  await expect(groups.filter({ hasText: 'Tasks' })).toHaveCount(0);
  await expect(page.getByRole('option').filter({ hasText: other.title })).toBeVisible();

  await search.fill(suffix);
  const taskOption = page.getByRole('option').filter({ hasText: taskTitle });
  await expect(groups.filter({ hasText: 'Tasks' })).toHaveCount(1);
  await expect(taskOption).toContainText(task.ref);
  await taskOption.click();
  await expect(editor.locator(`[data-mention-ref="${task.ref}"]`)).toBeVisible();
  await expect(search).toBeHidden();

  await page.keyboard.type(' @');
  await expect(search).toBeVisible();
  await search.fill(`CAFE MENU ${suffix.toUpperCase()}`);
  const docOption = page.getByRole('option').filter({ hasText: other.title });
  await expect(docOption).toContainText(other.ref);
  await docOption.click();
  await expect(editor.locator(`[data-mention-ref="${other.ref}"]`)).toBeVisible();

  await expectSaved(page);
  await expect.poll(async () => (await docContent(api, main.ref)).includes(other.ref)).toBe(true);
  const content = await docContent(api, main.ref);
  expect(content).toContain(task.ref);
  expect(content).not.toContain(suffix);
  expect(content).not.toContain('CAFE MENU');

  await editor.getByRole('button', { name: `Open ${task.ref}` }).click();
  await expect(page).toHaveURL(new RegExp(`task=${task.ref}`));
  await expect(taskPanel(page).getByRole('heading', { name: taskTitle, level: 2 })).toBeVisible();

  await page.getByRole('button', { name: 'Close panel' }).click();
  await expect(taskPanel(page)).toHaveCount(0);
  const socketsBefore = sockets.urls().length;
  await editor.getByRole('button', { name: `Open ${other.ref}` }).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${other.ref}$`));
  await expect(page.getByRole('heading', { name: other.title, level: 1 })).toBeVisible();
  await expect(docEditor(page, other.title)).toContainText('Recipes of the week.');
  expect(sockets.urls().length).toBe(socketsBefore + 1);
  await expect.poll(() => sockets.open().length).toBe(1);
});

test('[e2e:editor-pending-mention] the @ picker stays open when typed right after Enter, with the write still pending', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Pending mention'), contentMd: 'Mentions:' });
  const replies = await holdCollabReplies(page);
  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Mentions:');
  replies.hold();

  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('@');
  await expect(docStatus(page)).not.toHaveText(/^Saved/);

  const search = page.getByPlaceholder('Search tasks or docs');
  await expect(search).toBeVisible();
  await quietWindow(page, 1000);
  await expect(search).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type('x');
  await expect(search).toHaveValue('x');
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(editor.locator('p').filter({ hasText: /^@$/ })).toHaveCount(1);
  await expect(editor).not.toContainText('x');
});
