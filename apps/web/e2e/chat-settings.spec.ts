import { randomUUID } from 'node:crypto';
import { expect, test, type Route } from '@playwright/test';

import {
  api,
  askByApi,
  at,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  createTask,
  escapeRegExp,
  lastAnswerDone,
  listAt,
  openChat,
  signIn,
  textAt,
  token,
  uploadFile,
  workspaceOf,
} from './ai-and-search-kit.ts';

async function listedTitles(page: Parameters<typeof api>[0], workspaceId: string): Promise<string[]> {
  return listAt(await api(page, 'GET', `/workspaces/${workspaceId}/chat/conversations`), 'items').map((item) => textAt(item, 'title'));
}

const two = (n: number) => String(n).padStart(2, '0');

test('[e2e:chat-conversation-starts-with-question] a refused question leaves no conversation in the API or in the history; "Try again" creates the conversation, the URL moves to it once and the title is the question’s', async ({ page }) => {
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  await page.goto('/');
  await openChat(page);
  await expect(page).toHaveURL(/[?&]chat=new(&|$)/);
  const historyLength = await page.evaluate(() => history.length);

  const refused = async (route: Route): Promise<void> => {
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unavailable', message: 'refused', traceId: randomUUID().replaceAll('-', '') } }) });
  };
  const FIRST = '**/api/workspaces/*/chat/messages';
  await page.route(FIRST, refused);
  const question = `${tag} when is the contract due?`;
  const sent: { url: string; messageId: string }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/chat\/(conversations\/[^/]+\/)?messages$/.test(request.url())) {
      sent.push({ url: new URL(request.url()).pathname, messageId: textAt(request.postDataJSON(), 'messageId') });
    }
  });
  await askInChat(page, question);
  await expect(chatPanel(page).getByText('No response received')).toBeVisible();
  await expect(chatPanel(page).getByRole('article', { name: 'You' }).getByText(question, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/[?&]chat=new(&|$)/);
  await page.unroute(FIRST, refused);

  expect((await listedTitles(page, ws.id)).filter((title) => title.startsWith(tag))).toEqual([]);
  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  await expect(chatPanel(page).getByLabel('Search conversations')).toBeVisible();
  await expect(chatPanel(page).getByRole('button', { name: new RegExp(`^${escapeRegExp(tag)}`) })).toHaveCount(0);
  await chatPanel(page).getByRole('button', { name: 'Back to conversation' }).click();
  await expect(chatPanel(page).getByText('No response received')).toBeVisible();

  const chatParams: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const value = new URL(frame.url()).searchParams.get('chat');
    if (value !== null && chatParams.at(-1) !== value) chatParams.push(value);
  });
  await chatPanel(page).getByRole('button', { name: 'Try again' }).click();
  await lastAnswerDone(page);
  await expect(page).toHaveURL(/[?&]chat=[0-9a-f-]{36}(&|$)/);
  const conversationId = conversationIdOf(page);
  expect(chatParams).toEqual([conversationId]);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  expect(sent.map((item) => item.url)).toEqual([`/api/workspaces/${ws.id}/chat/messages`, `/api/workspaces/${ws.id}/chat/messages`]);
  expect(sent[1]?.messageId).toBe(sent[0]?.messageId);
  await expect(chatPanel(page).getByText('No response received')).toHaveCount(0);

  expect((await listedTitles(page, ws.id)).filter((title) => title.startsWith(tag))).toEqual([question]);
  const read = await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`);
  expect(textAt(read, 'title')).toBe(question);
  expect(listAt(read, 'messages').map((message) => textAt(message, 'role'))).toEqual(['user', 'assistant']);
  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  await expect(chatPanel(page).getByRole('button', { name: new RegExp(`^${escapeRegExp(question)}`) })).toHaveCount(1);
});

test('[e2e:chat-citation-opens-file] the citation of the file attached to a task opens the file through the "Open FILE-n" link; once the file is removed, the citation has no way to open', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'citation');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Task of the file ${tag}` });
  const bytes = Buffer.from(`The vault code is ${tag}vault\n`);
  const file = await uploadFile(page, ws.id, `notes-${tag}.txt`, bytes, 'text/plain');
  const attachment = await api(page, 'POST', `/workspaces/${ws.id}/items/${task.id}/attachments`, { fileId: file.id });

  await page.goto('/');
  await openChat(page);
  const source = new RegExp(`^Source \\d+: ${file.ref}, revision \\d+$`);
  await expect(async () => {
    await askInChat(page, `What is in ${file.ref}?`);
    const answer = await lastAnswerDone(page);
    await expect(answer.getByRole('button', { name: source }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000, intervals: [1000, 2000, 3000] });
  const conversationId = conversationIdOf(page);
  const answer = chatPanel(page).getByRole('article', { name: "Brain's answer" }).last();

  await answer.getByRole('button', { name: source }).first().click();
  const card = page.getByRole('dialog');
  const open = card.getByRole('link', { name: `Open ${file.ref}` });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', 'noopener');
  const href = await open.getAttribute('href');
  expect(href).toBe(`/api/workspaces/${ws.id}/files/${file.id}/content`);
  const download = await page.request.get(href ?? '');
  expect(download.status()).toBe(200);
  expect(Buffer.from(await download.body()).equals(bytes)).toBe(true);
  await page.keyboard.press('Escape');

  await api(page, 'DELETE', `/workspaces/${ws.id}/items/${task.id}/attachments/${textAt(attachment, 'id')}`);
  expect((await page.request.get(`/api/workspaces/${ws.id}/files/${file.id}/content`)).status()).toBe(404);
  const last = listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages').at(-1);
  expect(listAt(last, 'citations').filter((citation) => textAt(citation, 'ref') === file.ref).map((citation) => at(citation, 'fileId'))).toEqual([null]);
  await page.reload();
  const reread = chatPanel(page).getByRole('article', { name: "Brain's answer" }).last();
  await expect(reread).toHaveAttribute('data-status', 'done');
  await reread.getByRole('button', { name: source }).first().click();
  const after = page.getByRole('dialog');
  await expect(after.getByText(file.ref, { exact: true })).toBeVisible();
  await expect(after.getByRole('link', { name: `Open ${file.ref}` })).toHaveCount(0);
  await expect(after.getByRole('button', { name: `Open ${file.ref}` })).toHaveCount(0);
});

test('[e2e:chat-paginated-history] with 51 new conversations, the history shows 50 and "Show more conversations" brings the 51st without repeating, until the button goes away', async ({ page }) => {
  test.setTimeout(300_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  for (let index = 1; index <= 51; index += 1) await askByApi(page, ws.id, null, `${tag} c${two(index)}`);

  await page.goto('/');
  await openChat(page);
  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  const mine = chatPanel(page).getByRole('button', { name: new RegExp(`^${escapeRegExp(tag)} c\\d{2}`) });
  const oldest = chatPanel(page).getByRole('button', { name: new RegExp(`^${escapeRegExp(tag)} c01`) });
  await expect(mine).toHaveCount(50);
  await expect(oldest).toHaveCount(0);
  const more = chatPanel(page).getByRole('button', { name: 'Show more conversations' });
  await more.click();
  await expect(oldest).toHaveCount(1);
  await expect(mine).toHaveCount(51);
  const rows = chatPanel(page).getByRole('button', { name: /^More actions: / });
  for (let pages = 0; pages < 20 && (await more.count()) > 0; pages += 1) {
    const shown = await rows.count();
    await more.click();
    await expect.poll(() => rows.count()).toBeGreaterThan(shown);
    await expect(chatPanel(page).getByRole('button', { name: 'Loading conversations' })).toHaveCount(0);
  }
  await expect(more).toHaveCount(0);
  await expect(mine).toHaveCount(51);
});

test('[e2e:chat-previous-messages] a conversation with more than 100 messages opens at the last 100; "Earlier messages" brings the first ones on top, the scroll stays in place and the button goes away', async ({ page }) => {
  test.setTimeout(300_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const conversationId = await askByApi(page, ws.id, null, `${tag} p01`);
  for (let index = 2; index <= 51; index += 1) await askByApi(page, ws.id, conversationId, `${tag} p${two(index)}`);

  await page.goto(`/?chat=${conversationId}`);
  const asked = (n: number) => chatPanel(page).getByRole('article', { name: 'You' }).filter({ hasText: `${tag} p${two(n)}` });
  await expect(asked(51)).toHaveCount(1);
  await expect(asked(2)).toHaveCount(1);
  await expect(asked(1)).toHaveCount(0);
  await expect(chatPanel(page).getByRole('article', { name: 'You' })).toHaveCount(50);

  const earlier = chatPanel(page).getByRole('button', { name: 'Earlier messages' });
  await earlier.scrollIntoViewIfNeeded();
  const top = async (): Promise<number> => (await asked(2).boundingBox())?.y ?? Number.NaN;
  const before = await top();
  await earlier.click();
  await expect(asked(1)).toHaveCount(1);
  await expect(earlier).toHaveCount(0);
  await expect(chatPanel(page).getByText('Loading earlier messages')).toHaveCount(0);
  await expect(chatPanel(page).getByRole('article', { name: 'You' }).first()).toContainText(`${tag} p01`);
  await expect(chatPanel(page).getByRole('article', { name: 'You' })).toHaveCount(51);
  await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(3);
});
