import { expect, test, type Page, type Route } from '@playwright/test';

import {
  api,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  createDoc,
  createTask,
  escapeRegExp,
  isRecord,
  lastAnswerDone,
  listAt,
  openChat,
  signIn,
  textAt,
  token,
  workspaceOf,
  at,
} from './ai-and-search-kit.ts';

async function openMenuAndType(page: Page, text: string): Promise<void> {
  await chatPanel(page).getByRole('button', { name: 'Add to context' }).click();
  await page.getByPlaceholder('Search tasks, lists, docs, and files').pressSequentially(text);
}

test('[e2e:chat-context-and-file] the + menu searches on the server, task, doc and file become chips, the send waits for the file to attach and the answer cites the file after the extract', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'context');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Context task ${tag}` });
  const doc = await createDoc(page, ws.id, { title: `Context doc ${tag}`, listId: area.listId, contentMd: `Doc text ${tag}.` });
  const fileName = `notes-${tag}.txt`;
  const phrase = `The vault code is ${tag}vault`;

  await page.goto('/');
  await openChat(page);

  const searches: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/chat/context-options')) searches.push(new URL(request.url()).searchParams.get('q') ?? '');
  });
  let openSearch: () => void = () => undefined;
  const searchGate = new Promise<void>((resolve) => {
    openSearch = resolve;
  });
  await page.route('**/api/workspaces/*/chat/context-options*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('q') === tag) await searchGate;
    await route.continue();
  });
  await openMenuAndType(page, tag);
  const menu = page.getByRole('dialog');
  await expect(menu.getByText('Searching…')).toBeVisible();
  openSearch();
  const taskOption = menu.getByRole('option', { name: new RegExp(`${escapeRegExp(task.title)}.*${task.ref}`) });
  await expect(taskOption).toBeVisible();
  await expect(menu.getByText('Tasks', { exact: true })).toBeVisible();
  await expect(menu.getByText('Docs', { exact: true })).toBeVisible();
  await expect(menu.getByText('Searching…')).toBeHidden();
  expect(searches.filter((query) => query !== '')).toEqual([tag]);
  await taskOption.click();
  const chips = chatPanel(page).getByRole('list', { name: 'Conversation context' });
  await expect(chips.getByText(task.title)).toBeVisible();

  await openMenuAndType(page, `Context doc ${tag}`);
  const docOption = page.getByRole('dialog').getByRole('option', { name: new RegExp(escapeRegExp(`Context doc ${tag}`)) });
  await expect(docOption).toBeVisible();
  await expect(docOption.getByText(doc.ref)).toBeVisible();
  await docOption.click();
  await expect(chips.getByText(`Context doc ${tag}`)).toBeVisible();

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slowUpload = async (route: Route): Promise<void> => {
    await gate;
    await route.continue();
  };
  await page.route('**/api/workspaces/*/files?*', slowUpload);
  await chatPanel(page).getByRole('button', { name: 'Add to context' }).click();
  await page.getByLabel('Choose files').setInputFiles({ name: fileName, mimeType: 'text/plain', buffer: Buffer.from(`${phrase}\n`) });
  await expect(chips.getByText(/^Uploading… \d+%$/)).toBeVisible();
  await expect(chatPanel(page).getByText('Wait for the files to finish uploading.')).toBeVisible();
  const field = chatPanel(page).getByRole('textbox', { name: 'Message to Brain' });
  await field.fill(`What does the file say? ${tag}`);
  await expect(chatPanel(page).getByRole('button', { name: 'Send message' })).toBeDisabled();
  release();
  await expect(chips.getByText(fileName)).toBeVisible();
  await expect(chips.getByText(/^Uploading…/)).toHaveCount(0);
  await expect(chatPanel(page).getByRole('button', { name: 'Send message' })).toBeEnabled();

  const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/chat\/conversations\/[0-9a-f-]{36}\/messages$/.test(request.url()));
  await field.press('Enter');
  const body: unknown = (await sent).postDataJSON();
  expect(listAt(body, 'context').map((item) => textAt(item, 'kind')).sort()).toEqual(['doc', 'file', 'task']);
  for (const item of listAt(body, 'context')) expect(isRecord(item) ? Object.keys(item).sort() : null).toEqual(['id', 'kind']);
  await lastAnswerDone(page);
  const asked = chatPanel(page).getByRole('article', { name: 'You' }).last();
  await expect(asked.getByText(task.title)).toBeVisible();
  await expect(asked.getByText(`Context doc ${tag}`)).toBeVisible();
  await expect(asked.getByText(fileName)).toBeVisible();
  await expect(chatPanel(page).getByRole('list', { name: 'Conversation context' }).filter({ hasText: fileName })).toHaveCount(1);

  const conversationId = conversationIdOf(page);
  const attachments = await api(page, 'GET', `/workspaces/${ws.id}/items/${conversationId}/attachments`);
  expect(JSON.stringify(attachments)).toContain(fileName);
  await expect(async () => {
    await openMenuAndType(page, fileName);
    await page.getByRole('dialog').getByRole('option', { name: new RegExp(escapeRegExp(fileName)) }).click({ timeout: 3000 });
    await askInChat(page, `What does the file say? ${phrase}`);
    const answer = await lastAnswerDone(page);
    await expect(answer.getByRole('button', { name: /^Source \d+: FILE-\d+, revision \d+$/ }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 45_000, intervals: [1000, 2000, 3000] });
  const last = listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages').at(-1);
  expect(listAt(last, 'citations').map((citation) => textAt(citation, 'kind'))).toContain('file');
  expect(at(last, 'status')).toBe('done');
});
