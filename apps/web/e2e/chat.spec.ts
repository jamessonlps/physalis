import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';

import { taskPanel } from './helpers.ts';
import {
  aiBudgets,
  answers,
  api,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  createTask,
  holdAnswers,
  isRecord,
  lastAnswerDone,
  listAt,
  openChat,
  pickModel,
  signIn,
  sseBody,
  textAt,
  token,
  workspaceOf,
} from './ai-and-search-kit.ts';

function failedStream(failure: unknown, errorCode: string) {
  return async (route: Route): Promise<void> => {
    const request = route.request();
    const sent: unknown = request.postDataJSON();
    const conversationId = /conversations\/([0-9a-f-]{36})\/messages/.exec(request.url())?.[1];
    if (conversationId === undefined || !isRecord(sent)) throw new Error('the request is not the chat send');
    const createdAt = new Date().toISOString();
    const assistantId = randomUUID();
    const body = sseBody([
      {
        type: 'start',
        conversationId,
        userMessage: { id: textAt(sent, 'messageId'), role: 'user', status: null, markdown: textAt(sent, 'text'), createdAt, context: [], feedback: null },
        assistantMessageId: assistantId,
        provider: 'fake',
        model: 'fake-chat',
        traceId: randomUUID().replaceAll('-', ''),
      },
      {
        type: 'failed',
        message: { id: assistantId, role: 'assistant', status: 'failed', markdown: '', createdAt, provider: 'fake', model: 'fake-chat', errorCode, feedback: null },
        failure,
      },
    ]);
    await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' }, body });
  };
}

function refusal(status: number, code: string, details?: unknown) {
  return async (route: Route): Promise<void> => {
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code, message: 'refused', traceId: randomUUID().replaceAll('-', ''), ...(details === undefined ? {} : { details }) } }),
    });
  };
}

const MESSAGES = '**/api/workspaces/*/chat/conversations/*/messages';

async function withStub(page: Page, handler: (route: Route) => Promise<void>, action: () => Promise<void>): Promise<void> {
  await page.route(MESSAGES, handler);
  try {
    await action();
  } finally {
    await page.unroute(MESSAGES, handler);
  }
}

test('[e2e:chat-with-fake-ai] asking opens the panel with the I key, shows the lookup and the [1] source, the item opens the task panel, and the history and a reload reopen the conversation', async ({ page }) => {
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'chat');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Launch plan ${tag}` });
  const posts: { url: string; type: string; accept: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/chat\/(conversations\/[^/]+\/)?messages$/.test(request.url())) {
      posts.push({ url: new URL(request.url()).pathname, type: request.resourceType(), accept: request.headers()['accept'] });
    }
  });

  await page.goto('/');
  await openChat(page);
  await expect(page).toHaveURL(/[?&]chat=new(&|$)/);
  await expect(chatPanel(page).getByRole('button', { name: /^Model: / })).toBeVisible();
  const historyLength = await page.evaluate(() => history.length);

  const question = `${tag} What is the state of ${task.ref}?`;
  await askInChat(page, question);
  await expect(page).toHaveURL(/[?&]chat=[0-9a-f-]{36}(&|$)/);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  const answer = await lastAnswerDone(page);
  await expect(answer.getByText(`Read ${task.ref}`)).toBeVisible();
  const order = await answer.evaluate((element) => {
    const trace = element.querySelector('[data-slot="tool-call-trace"]');
    const text = element.querySelector('p');
    return trace !== null && text !== null && Boolean(trace.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);

  await answer.getByRole('button', { name: new RegExp(`^Source 1: ${task.ref}, revision \\d+$`) }).first().click();
  const card = page.getByRole('dialog');
  await expect(card.getByText(task.ref, { exact: true })).toBeVisible();
  await expect(card.getByText(/^revision \d+$/)).toBeVisible();
  await expect(card.getByText(task.title).first()).toBeVisible();
  await card.getByRole('button', { name: `Open ${task.ref}` }).click();
  await expect(page).toHaveURL(new RegExp(`task=${task.ref}`));
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();

  expect(posts).toHaveLength(1);
  expect(posts[0]?.url).toBe(`/api/workspaces/${ws.id}/chat/messages`);
  expect(posts[0]?.type).toBe('fetch');
  expect(posts[0]?.accept).toContain('text/event-stream');

  const conversationId = conversationIdOf(page);
  await taskPanel(page).getByRole('button', { name: 'Close panel' }).click();
  await expect(taskPanel(page)).toBeHidden();
  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  const row = chatPanel(page).getByRole('button', { name: new RegExp(`^${tag}`) });
  await expect(row).toBeVisible();
  await row.click();
  await page.reload();
  expect(conversationIdOf(page)).toBe(conversationId);
  await expect(chatPanel(page).getByRole('article', { name: 'You' }).getByText(question, { exact: true })).toBeVisible();
  await expect(answers(page).last()).toHaveAttribute('data-status', 'done');
  await expect(answers(page).last().getByText(`Read ${task.ref}`)).toBeVisible();
});

test('[e2e:chat-stop-and-retry] stopping keeps the text and the "You stopped the response." line; the real failure from too many answers asks for "Try again", which resends with a new answerId', async ({ page, context }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  await page.goto('/');
  await openChat(page);

  await askInChat(page, `${tag} wait until stopped`);
  await expect(page).toHaveURL(/[?&]chat=[0-9a-f-]{36}(&|$)/);
  const conversationId = conversationIdOf(page);
  const first = answers(page).last();
  await expect(first.getByText(/^I received/)).toBeVisible();
  const kept = await first.getByRole('paragraph').first().innerText();
  await page.evaluate(() => {
    const seen: string[] = [];
    Reflect.set(window, '__answerStatuses', seen);
    const root = document.querySelector('aside[aria-label="AI chat"]');
    if (root === null) throw new Error('the chat panel is not on screen');
    const read = (): void => {
      const status = [...root.querySelectorAll('[data-slot="chat-message"][data-role="assistant"]')].at(-1)?.getAttribute('data-status');
      if (typeof status === 'string' && seen.at(-1) !== status) seen.push(status);
    };
    read();
    new MutationObserver(read).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'] });
  });
  await chatPanel(page).getByRole('button', { name: 'Stop response' }).click();
  await expect(first).toHaveAttribute('data-status', 'stopped');
  await expect(first.getByText('You stopped the response.')).toBeVisible();
  await expect(first.getByRole('paragraph').first()).toHaveText(kept);
  await expect(chatPanel(page).getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await expect(chatPanel(page).getByText('No response received')).toHaveCount(0);
  await expect
    .poll(async () => textAt(listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages').at(-1), 'status'), { timeout: 10_000 })
    .toBe('stopped');
  await expect(first).toHaveAttribute('data-status', 'stopped');
  await expect(chatPanel(page).getByRole('button', { name: 'Stop response' })).toHaveCount(0);
  const statuses = await page.evaluate(() => JSON.stringify(Reflect.get(window, '__answerStatuses')));
  expect(statuses).toBe('["streaming","stopped"]');

  const before = (await aiBudgets(page, ws.id))['fake'];
  const release = await holdAnswers(page, context, ws.id, 3);
  try {
    await expect.poll(async () => (await aiBudgets(page, ws.id))['fake']?.inFlight).toBe(3);
    await askInChat(page, `${tag} second question`);
    const failed = answers(page).last();
    await expect(failed).toHaveAttribute('data-status', 'failed');
    await expect(failed.getByText('The answer is incomplete.')).toBeVisible();
    await expect(failed.getByRole('button', { name: 'Copy response' })).toHaveCount(0);
    await expect(failed.getByRole('button', { name: 'Good response' })).toHaveCount(0);
    await expect(chatPanel(page).getByText('No response received')).toBeVisible();
    await expect(chatPanel(page).getByText('Too many responses are in progress. Wait a few seconds and try again.')).toBeVisible();
  } finally {
    release();
  }
  await expect.poll(async () => (await aiBudgets(page, ws.id))['fake']?.inFlight).toBe(before?.inFlight ?? 0);

  const failedId = textAt(listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages').at(-1), 'id');
  const retried = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(`/chat/conversations/${conversationId}/retry`));
  await chatPanel(page).getByRole('button', { name: 'Try again' }).click();
  const body: unknown = (await retried).postDataJSON();
  expect(textAt(body, 'answerId')).toMatch(/^[0-9a-f-]{36}$/);
  expect(textAt(body, 'answerId')).not.toBe(failedId);
  expect(textAt(body, 'provider')).toBe('fake');
  await expect(answers(page).last()).toHaveAttribute('data-status', 'done');
  await expect(chatPanel(page).getByText('No response received')).toHaveCount(0);
  const final = listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages');
  expect(textAt(final.at(-1), 'status')).toBe('done');
  expect(textAt(final.at(-1), 'id')).toBe(textAt(body, 'answerId'));
});

test('[e2e:chat-failures] limit, adjustment, policy and a network refusal show the right sentences, with no provider name, and the resend uses the same messageId', async ({ page }) => {
  const tag = token();
  await signIn(page);
  await page.goto('/');
  await openChat(page);
  await askInChat(page, `${tag} first question`);
  await lastAnswerDone(page);
  const notice = chatPanel(page).locator('[data-slot="callout"]');
  const field = chatPanel(page).getByRole('textbox', { name: 'Message to Brain' });
  const names = /Test provider|Test reply|fake|Local only/i;
  const expectNoNames = async () => {
    await expect(notice).toHaveCount(1);
    expect((await notice.allInnerTexts()).join('\n')).not.toMatch(names);
  };

  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await withStub(page, failedStream({ kind: 'limit', reason: 'ai_daily_limit', provider: 'fake', limitMicros: 5_000_000, resetsAt: tomorrow }, 'ai_daily_limit'), async () => {
    await askInChat(page, `${tag} limit question`);
    await expect(chatPanel(page).getByText('Daily limit reached')).toBeVisible();
  });
  await expect(chatPanel(page).getByText(/^The limit of \$5\.00 per day was reached and resets in .+\. Choose another model to continue now\.$/)).toBeVisible();
  await expect(field).toBeDisabled();
  await expect(field).toHaveAttribute('placeholder', 'Limit reached. Choose another model to continue.');
  await pickModel(page, /Local test reply/);
  await expect(field).toBeEnabled();
  await expect(chatPanel(page).getByRole('button', { name: 'Resend question' })).toBeVisible();
  await expectNoNames();

  await withStub(page, failedStream({ kind: 'provider', provider: 'fake', code: 'provider_auth' }, 'provider_auth'), async () => {
    await askInChat(page, `${tag} setup question`);
    await expect(chatPanel(page).getByText('AI needs setup')).toBeVisible();
  });
  await expect(chatPanel(page).getByText("The server couldn't use this model. Check the models in Settings > AI or choose another one.")).toBeVisible();
  await expectNoNames();
  await chatPanel(page).getByRole('button', { name: 'Open AI settings' }).click();
  await expect(page).toHaveURL(/\/settings\/ai/);
  await expect(page.getByRole('heading', { name: 'AI', level: 1 })).toBeVisible();

  const policyQuestion = `${tag} policy question`;
  await withStub(page, refusal(409, 'conflict', { reason: 'ai_policy_local_only' }), async () => {
    await askInChat(page, policyQuestion);
    await expect(chatPanel(page).getByText('This context needs another model')).toBeVisible();
  });
  await expect(chatPanel(page).getByText("This model can't read some items in the context. Choose a model that runs on this machine or remove the items from the context.")).toBeVisible();
  await expectNoNames();
  await expect(chatPanel(page).getByRole('article', { name: 'You' }).getByText(policyQuestion, { exact: true })).toBeVisible();

  const networkQuestion = `${tag} network question`;
  const sentIds: string[] = [];
  const record = (request: { method(): string; url(): string; postDataJSON(): unknown }) => {
    if (request.method() === 'POST' && request.url().endsWith('/messages')) sentIds.push(textAt(request.postDataJSON(), 'messageId'));
  };
  page.on('request', record);
  await withStub(page, refusal(503, 'unavailable'), async () => {
    await askInChat(page, networkQuestion);
    await expect(chatPanel(page).getByText('No response received')).toBeVisible();
  });
  await expect(chatPanel(page).getByText('The connection to the server dropped. Nothing was changed. Check your connection and try again.')).toBeVisible();
  await expectNoNames();
  await chatPanel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(answers(page).last()).toHaveAttribute('data-status', 'done');
  await expect(chatPanel(page).getByText('No response received')).toHaveCount(0);
  page.off('request', record);
  expect(sentIds).toHaveLength(2);
  expect(sentIds[1]).toBe(sentIds[0]);
});
