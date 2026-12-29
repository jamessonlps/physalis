import type { ChatMessageOutput, ChatStreamEvent } from '@physalis/contracts';
import { NEW_CHAT } from '@physalis/ui';
import { InfiniteQueryObserver, QueryCache, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { ConversationRead } from '../../api/workflows/chat';
import { historyItemsOf, readOfPages, singlePage, type ConversationPages } from '../../api/workflows/chat-pages';
import { queryKeys } from '../../api/query-keys/index';
import { chatActionsFor, chatLiveOf, chatShownId, chatTurnsSettled, conversationQuery, historyQuery } from '../api-areas/chat';
import * as chatStore from './chat-store';
import { buildChatActions } from './chat';
import { buildDocActions } from './docs';
import { createAppQueryClient } from '../query-client';
import { getState, resetState } from './engine/store';

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  vi.useFakeTimers();
  resetState();
  chatStore.resetChat();
});

afterEach(() => {
  chatStore.resetChat();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const conversationOf = (id: string | null) => chatStore.getChatState().conversations.find((item) => item.id === id);

describe('[web:chat-web-mock] the simulated chat follows the new shapes', () => {
  it('[web:chat-web-mock] OpenAI simulates the day\'s limit with the value and with when it renews, with no provider name and no answer', async () => {
    const actions = buildChatActions();
    actions.select({ providerId: 'openai', modelId: 'gpt-6.2-sol' });
    const send = actions.send(null, "What's due this week?");
    await vi.runAllTimersAsync();
    const id = await send;
    expect(id).not.toBeNull();
    const failure = chatStore.getChatState().failures[id ?? ''];
    expect(failure).toMatchObject({ kind: 'limit', providerId: 'openai', limit: 'US$ 5,00' });
    expect(failure?.kind === 'limit' ? failure.resetsAt : undefined).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(conversationOf(id)?.messages.map((message) => message.role)).toEqual(['user']);
  });

  it('[web:chat-web-mock] Gemini leaves the answer failed, with no text, with retry/provider; retrying with another model answers', async () => {
    const actions = buildChatActions();
    actions.select({ providerId: 'google', modelId: 'gemini-4-neon' });
    const send = actions.send(null, "What's due this week?");
    await vi.runAllTimersAsync();
    const id = (await send) ?? '';
    const failed = conversationOf(id)?.messages[1];
    expect(failed).toMatchObject({ role: 'assistant', status: 'failed', markdown: '' });
    expect(chatStore.getChatState().failures[id]).toEqual({ kind: 'retry', reason: 'provider' });

    actions.select({ providerId: 'anthropic', modelId: 'claude-sonnet-5-5' });
    const retry = actions.retry(id);
    await vi.runAllTimersAsync();
    expect(await retry).toEqual({ ok: true });
    expect(conversationOf(id)?.messages.map((message) => message.status)).toEqual([undefined, 'failed', 'done']);
    expect(chatStore.getChatState().failures[id]).toBeUndefined();
    chatStore.retryQuestion(id);
    expect(conversationOf(id)?.messages).toHaveLength(3);
  });

  it('[web:chat-web-mock] stopping keeps the text that arrived and marks it stopped, with no query in progress', async () => {
    const actions = buildChatActions();
    const id = chatStore.sendQuestion(null, 'Which tasks have no assignee?');
    await vi.advanceTimersByTimeAsync(720);
    const stop = actions.stop(id);
    await vi.runAllTimersAsync();
    expect(await stop).toEqual({ ok: true });
    const answer = conversationOf(id)?.messages[1];
    expect(answer?.status).toBe('stopped');
    expect(answer?.markdown).not.toBe('');
    expect(answer?.toolCalls?.some((call) => call.status === 'running')).toBe(false);
  });

  it('[web:chat-web-mock] the + menu filters by the text, without accent or case, and with no text it offers everything', () => {
    const all = chatStore.chatContextOptions(getState(), '');
    expect(new Set(all.map((item) => item.kind))).toEqual(new Set(['task', 'list', 'doc', 'file']));
    const found = chatStore.chatContextOptions(getState(), 'IMPÓRT');
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(all.length);
    expect(found.every((item) => `${item.label} ${item.hint ?? ''}`.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').includes('import'))).toBe(true);
    expect(chatStore.chatContextOptions(getState(), 'zzz-none')).toEqual([]);
  });

  it('[web:chat-web-mock] attachFiles puts the ready chip, with no upload, and returns the conversation (the new one stays new)', async () => {
    const actions = buildChatActions();
    const file = new File(['abc'], 'proposal.txt', { type: 'text/plain' });
    const attached = actions.attachFiles(null, [file]);
    await vi.runAllTimersAsync();
    expect(await attached).toBe(NEW_CHAT);
    const again = actions.attachFiles('c-semresp', [file]);
    await vi.runAllTimersAsync();
    expect(await again).toBe('c-semresp');
    expect(chatStore.getChatState().context).toEqual([{ kind: 'file', id: 'proposal.txt-3', label: 'proposal.txt', hint: '1 KB' }]);
  });

  it('[web:chat-web-mock] rating, renaming and deleting answer like the API; the saved doc of the answer is born with the title and the text', async () => {
    const actions = buildChatActions();
    const rated = actions.rate('c-semresp', 'c-semresp-2', { rating: 'down', reason: 'outdated' });
    const renamed = actions.rename('c-semresp', 'No owner');
    const removed = actions.remove('c-search');
    const created = buildDocActions().create({ kind: 'space', id: 'sp-physalis' }, { title: 'Deadlines', contentMd: 'The deadline is Friday.' });
    await vi.runAllTimersAsync();
    expect(await rated).toEqual({ ok: true });
    expect(await renamed).toEqual({ ok: true });
    expect(await removed).toEqual({ ok: true });
    const doc = await created;
    expect(doc.ok).toBe(true);
    const record = doc.ok ? getState().docs.find((item) => item.id === doc.id) : undefined;
    expect(record).toMatchObject({ title: 'Deadlines', contentMd: 'The deadline is Friday.' });
    expect(conversationOf('c-semresp')?.messages[1]?.feedback).toEqual({ rating: 'down', reason: 'outdated' });
    expect(conversationOf('c-search')).toBeUndefined();
  });
});

describe('[web:chat-web-wired] the chat in both modes', () => {
  it('[web:chat-web-wired] useChat, the + menu with the text and the actions exist in both sets of hooks', async () => {
    const { mockHooks } = await import('../mock-hooks');
    const { apiHooks } = await import('../api-hooks');
    for (const hooks of [mockHooks, apiHooks]) {
      expect(typeof hooks.useChat).toBe('function');
      expect(hooks.useChatContextOptions).toHaveLength(1);
      expect(typeof hooks.useChatActions).toBe('function');
      expect(typeof hooks.useChatReopenId).toBe('function');
    }
    expect(mockHooks.useChat).toHaveLength(1);
    expect(apiHooks.useChat).toHaveLength(1);
  });
});

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONV = '019a0000-0000-7000-8000-000000000c01';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TASK_ID = '019a0000-0000-7000-8000-000000000c04';
const DOC_ID = '019a0000-0000-7000-8000-000000000c05';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-11-19T12:00:00.000Z';
const OWNER = `ana:${WS}`;

interface Sent {
  url: string;
  body: { messageId: string; text: string; context: { kind: string; id: string }[]; here?: { kind: string; id: string } };
  signal: AbortSignal | undefined;
}

const frame = (event: ChatStreamEvent) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

function userOutput(sent: Sent): ChatMessageOutput {
  return { id: sent.body.messageId, role: 'user', status: null, markdown: sent.body.text, createdAt: AT, context: [], feedback: null };
}

function startOf(sent: Sent): ChatStreamEvent {
  return { type: 'start', conversationId: CONV, userMessage: userOutput(sent), assistantMessageId: ANSWER, provider: 'fake', model: 'fake-chat', traceId: TRACE };
}

const doneEvent: ChatStreamEvent = {
  type: 'done',
  message: { id: ANSWER, role: 'assistant', status: 'done', markdown: 'The deadline is Friday.', createdAt: AT, toolCalls: [], model: 'fake-chat', feedback: null },
};

function sse(frames: readonly string[], signal: AbortSignal | undefined, hang = false): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of frames) controller.enqueue(encoder.encode(chunk));
      if (!hang) controller.close();
      else signal?.addEventListener('abort', () => { controller.error(new DOMException('Stopped', 'AbortError')); });
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

type Reply = (sent: Sent) => Promise<Response>;

function fakeServer(replies: Reply[]) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const raw: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const request: Sent = { url, body: { messageId: '', text: '', context: [], ...(typeof raw === 'object' && raw !== null ? raw : {}) }, signal: init?.signal ?? undefined };
    sent.push(request);
    const reply = replies.shift();
    return reply === undefined ? Promise.reject(new Error('unexpected request')) : reply(request);
  });
  return sent;
}

const answers: Reply = (request) => Promise.resolve(sse([frame(startOf(request)), frame({ type: 'delta', text: 'The deadline' }), frame(doneEvent)], request.signal));
const serverError: Reply = () => Promise.resolve(new Response(JSON.stringify({ error: { code: 'internal', message: 'failed', traceId: TRACE } }), { status: 500, headers: { 'Content-Type': 'application/json' } }));

const conversationReply =
  (status: 'streaming' | 'stopped'): Reply =>
  () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          id: CONV,
          title: 'Deadlines',
          selection: null,
          earlierCursor: null,
          messages: [
            { id: '019a0000-0000-7000-8000-000000000c02', role: 'user', status: null, markdown: 'What is the deadline?', createdAt: AT, feedback: null },
            { id: ANSWER, role: 'assistant', status, markdown: 'O pra', createdAt: AT, feedback: null },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

function gate(reply: Reply) {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const held: Reply = async (request) => {
    await opened;
    return reply(request);
  };
  return { held, open };
}

const holdsStream: Reply = (request) => Promise.resolve(sse([frame(startOf(request)), frame({ type: 'delta', text: 'O pra' })], request.signal, true));

function cachedConversation(queryClient: QueryClient) {
  return readOfPages(queryClient.getQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV)));
}

function rawCache(queryClient: QueryClient) {
  return queryClient.getQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV));
}

const EMPTY_READ: ConversationRead = { conversation: { id: CONV, title: 'Deadlines', messages: [] }, selection: null, earlierCursor: null, failures: {} };

function apiChat() {
  const queryClient = new QueryClient();
  queryClient.setQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV), singlePage(EMPTY_READ));
  return { queryClient, actions: chatActionsFor(queryClient, WS, OWNER) };
}

describe('the chat in API mode (data/api-areas/chat.ts)', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    apiChat().actions.reset();
  });

  it('[web-api:chat-web-client] the context goes in the question and is cleared on send: the next question goes out without it; each person and workspace has its own', async () => {
    const sent = fakeServer([answers, answers, answers]);
    const { actions } = apiChat();
    actions.addContext({ kind: 'task', id: TASK_ID, label: 'Review contract', hint: 'TASK-12' });
    actions.addContext({ kind: 'doc', id: DOC_ID, label: 'Minutes' });
    const other = chatActionsFor(new QueryClient(), WS, `bia:${WS}`);

    expect(await actions.send(CONV, 'What is the deadline?')).toBe(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[0]?.url).toBe(`/api/workspaces/${WS}/chat/conversations/${CONV}/messages`);
    expect(sent[0]?.body.context).toEqual([
      { kind: 'task', id: TASK_ID },
      { kind: 'doc', id: DOC_ID },
    ]);

    await actions.send(CONV, 'And then?');
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    expect(sent[1]?.body.context).toEqual([]);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });

    actions.addContext({ kind: 'task', id: TASK_ID, label: 'Review contract' });
    await other.send(CONV, 'No context');
    await vi.waitFor(() => { expect(sent).toHaveLength(3); });
    expect(sent[2]?.body.context).toEqual([]);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
  });

  it('[web-api:chat-web-turn] the end of the turn writes the question and the answer to the conversation\'s cache and releases the live one', async () => {
    fakeServer([answers]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(cachedConversation(queryClient)?.conversation.messages).toMatchObject([
      { role: 'user', markdown: 'What is the deadline?' },
      { id: ANSWER, role: 'assistant', status: 'done', markdown: 'The deadline is Friday.' },
    ]);
  });

  it('[web-api:chat-web-turn] the refusal keeps the question stored, and "Try again" resends it with the same messageId', async () => {
    const sent = fakeServer([serverError, answers]);
    const { queryClient, actions } = apiChat();
    actions.addContext({ kind: 'task', id: TASK_ID, label: 'Review contract' });
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.failure).toEqual({ kind: 'retry', reason: 'network' }); });
    expect(chatLiveOf(WS, CONV)?.pending).toMatchObject({ messageId: sent[0]?.body.messageId, text: 'What is the deadline?' });
    expect(chatLiveOf(WS, CONV)?.question?.markdown).toBe('What is the deadline?');

    expect(await actions.retry(CONV)).toEqual({ ok: true });
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[1]?.url).toBe(sent[0]?.url);
    expect(sent[1]?.body).toEqual(sent[0]?.body);
    expect(sent[1]?.body.context).toEqual([{ kind: 'task', id: TASK_ID }]);
    expect(cachedConversation(queryClient)?.conversation.messages.map((message) => message.id)).toEqual([sent[0]?.body.messageId, ANSWER]);
  });

  it('[web-api:chat-web-turn] with no stored question, "Try again" asks for a new answer through the retry route', async () => {
    const sent = fakeServer([(request) => Promise.resolve(sse([frame(doneEvent)], request.signal))]);
    const { actions } = apiChat();
    await actions.retry(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[0]?.url).toBe(`/api/workspaces/${WS}/chat/conversations/${CONV}/retry`);
  });

  it('[web-api:chat-send-open-page] the send carries the open page, and "Try again" resends the question with the page that is open now', async () => {
    const LIST = '019a0000-0000-7000-8000-000000000c11';
    const sent = fakeServer([serverError, answers]);
    const { actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?', { kind: 'list', id: LIST });
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.failure).toEqual({ kind: 'retry', reason: 'network' }); });
    expect(sent[0]?.body.here).toEqual({ kind: 'list', id: LIST });
    expect(await actions.retry(CONV, undefined, { kind: 'task', id: 'TASK-7' })).toEqual({ ok: true });
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[1]?.body).toEqual({ ...sent[0]?.body, here: { kind: 'task', id: 'TASK-7' } });
  });

  it('[web-api:chat-send-open-page] the first question and the retry of the last answer carry the page; with no page, the `here` key is not sent', async () => {
    const sent = fakeServer([answers, (request) => Promise.resolve(sse([frame(doneEvent)], request.signal)), answers]);
    const { actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[0]?.body).not.toHaveProperty('here');
    await actions.retry(CONV, undefined, { kind: 'doc', id: 'DOC-3' });
    await vi.waitFor(() => { expect(sent.some((request) => request.url.endsWith('/retry'))).toBe(true); });
    const retried = sent.find((request) => request.url.endsWith('/retry'));
    expect(retried?.body.here).toEqual({ kind: 'doc', id: 'DOC-3' });
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    await actions.retry(CONV);
    await vi.waitFor(() => { expect(sent.filter((request) => request.url.endsWith('/retry'))).toHaveLength(2); });
    expect(sent.filter((request) => request.url.endsWith('/retry')).at(-1)?.body).not.toHaveProperty('here');
  });

  it('[web-api:chat-send-open-page] the first question, which creates the conversation, also carries the open page', async () => {
    const sent = fakeServer([answers]);
    const { actions } = apiChat();
    void actions.send(null, 'What is the deadline?', { kind: 'doc', id: 'DOC-3' });
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]?.url).toBe(`/api/workspaces/${WS}/chat/messages`);
    expect(sent[0]?.body.here).toEqual({ kind: 'doc', id: 'DOC-3' });
  });

  it('[web-api:chat-web-turn] stopping aborts the stream: the answer keeps the text that arrived, stopped, in the cache', async () => {
    const sent = fakeServer([holdsStream, conversationReply('streaming'), conversationReply('stopped')]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    await actions.stop(CONV);
    expect(sent[0]?.signal?.aborted).toBe(true);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent).toHaveLength(3);
    expect(cachedConversation(queryClient)?.conversation.messages[1]).toMatchObject({ id: ANSWER, status: 'stopped', markdown: 'O pra' });
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] stopping re-reads the conversation until the server writes stopped, without writing the streaming read to the cache', async () => {
    const second = gate(conversationReply('stopped'));
    const sent = fakeServer([holdsStream, conversationReply('streaming'), second.held]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    await actions.stop(CONV);
    await vi.waitFor(() => { expect(sent).toHaveLength(3); });
    expect(sent[1]?.url).toMatch(new RegExp(`^/api/workspaces/${WS}/chat/conversations/${CONV}(\\?|$)`));
    expect(cachedConversation(queryClient)?.conversation.messages[1]).toMatchObject({ id: ANSWER, status: 'stopped' });
    expect(chatLiveOf(WS, CONV)?.answer).toMatchObject({ id: ANSWER, status: 'stopped' });
    second.open();
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(cachedConversation(queryClient)?.conversation.messages[1]).toMatchObject({ id: ANSWER, status: 'stopped', markdown: 'O pra' });
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] a network error or a 5xx on the re-read, with the panel closed, does not send the app to the unavailable-server page', async () => {
    const failed = vi.fn();
    const queryClient = new QueryClient({ queryCache: new QueryCache({ onError: failed }) });
    queryClient.setQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV), singlePage(EMPTY_READ));
    const actions = chatActionsFor(queryClient, WS, OWNER);
    const sent = fakeServer([holdsStream, serverError]);
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    await actions.stop(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent).toHaveLength(2);
    expect(failed).not.toHaveBeenCalled();
    expect(cachedConversation(queryClient)?.conversation.messages[1]).toMatchObject({ id: ANSWER, status: 'stopped' });
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] signing out while waiting for the re-read invalidates nothing and does not write the conversation', async () => {
    const reread = gate(conversationReply('stopped'));
    const sent = fakeServer([holdsStream, reread.held]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    await actions.stop(CONV);
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    const before = rawCache(queryClient);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    actions.reset();
    reread.open();
    await chatTurnsSettled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(rawCache(queryClient)).toBe(before);
    expect(chatLiveOf(WS, CONV)).toBeNull();
  });

  it('[web-api:chat-web-turn] stopping before the start keeps the question in view and stored; "Try again" resends it with the same messageId', async () => {
    const hangs: Reply = (request) =>
      new Promise((_, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new DOMException('Stopped', 'AbortError'));
        });
      });
    const sent = fakeServer([hangs, answers]);
    const { actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    await actions.stop(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.failure).toEqual({ kind: 'retry', reason: 'interrupted' }); });
    expect(chatLiveOf(WS, CONV)?.question?.markdown).toBe('What is the deadline?');

    await actions.retry(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)).toBeNull(); });
    expect(sent[1]?.body.messageId).toBe(sent[0]?.body.messageId);
  });

  it('[web-api:chat-web-turn] stopping and asking again right away: the late outcome of the stopped turn does not erase the live answer of the new one', async () => {
    const sent = fakeServer([
      (request) => Promise.resolve(sse([frame(startOf(request)), frame({ type: 'delta', text: 'O pra' })], request.signal, true)),
      (request) => Promise.resolve(sse([], request.signal, true)),
    ]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });

    const cancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(async (filters) => {
      await actions.send(CONV, 'And then?');
      await cancel(filters);
    });
    await actions.stop(CONV);
    await vi.waitFor(() => { expect(cachedConversation(queryClient)?.conversation.messages[1]).toMatchObject({ id: ANSWER, status: 'stopped' }); });
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent[0]?.signal?.aborted).toBe(true);
    expect(chatLiveOf(WS, CONV)?.question?.markdown).toBe('And then?');
    expect(chatLiveOf(WS, CONV)?.answer?.status).toBe('streaming');
    expect(sent[1]?.signal?.aborted).toBe(false);
  });

  it('[web-api:chat-web-client] the reset (signing out) aborts the answer and the send in progress and releases the live one; nothing continues afterward', async () => {
    const requests: FakeUpload[] = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class extends FakeUpload {
        constructor() {
          super();
          requests.push(this);
        }
      },
    );
    const sent = fakeServer([(request) => Promise.resolve(sse([frame(startOf(request)), frame({ type: 'delta', text: 'O pra' })], request.signal, true))]);
    const { queryClient, actions } = apiChat();
    await actions.send(CONV, 'What is the deadline?');
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    await actions.attachFiles(CONV, [new File(['minutes'], 'minutes.txt', { type: 'text/plain' })]);
    await vi.waitFor(() => { expect(requests[0]?.sent).toBe(true); });
    const before = rawCache(queryClient);

    actions.reset();
    expect(sent[0]?.signal?.aborted).toBe(true);
    expect(requests[0]?.aborted).toBe(true);
    expect(chatLiveOf(WS, CONV)).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(chatLiveOf(WS, CONV)).toBeNull();
    expect(rawCache(queryClient)).toBe(before);
    expect(sent).toHaveLength(1);
  });
});

class FakeUpload {
  readonly upload = { addEventListener: () => undefined };
  withCredentials = false;
  readonly status = 0;
  readonly responseText = '';
  sent = false;
  aborted = false;
  private readonly onAbort: (() => void)[] = [];
  addEventListener(type: string, listener: () => void) {
    if (type === 'abort') this.onAbort.push(listener);
  }
  open() {}
  setRequestHeader() {}
  getResponseHeader() {
    return null;
  }
  send() {
    this.sent = true;
  }
  abort() {
    this.aborted = true;
    for (const listener of this.onAbort) listener();
  }
}

describe('the first question and the pages in API mode', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    apiChat().actions.reset();
  });

  const FIRST_URL = `/api/workspaces/${WS}/chat/messages`;

  it('[web-api:chat-adjustments-first-question] the live answer of "new" passes to the id at the start without duplicating, and the send returns the new conversation\'s id', async () => {
    const held = gate(answers);
    const sent = fakeServer([held.held]);
    const queryClient = new QueryClient();
    const actions = chatActionsFor(queryClient, WS, OWNER);
    const started = actions.send(null, 'What is the contract deadline?');
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]?.url).toBe(FIRST_URL);
    expect(chatLiveOf(WS, NEW_CHAT)?.question).toMatchObject({ id: sent[0]?.body.messageId, markdown: 'What is the contract deadline?' });
    expect(chatLiveOf(WS, NEW_CHAT)?.answer?.status).toBe('streaming');
    expect(chatLiveOf(WS, CONV)).toBeNull();
    held.open();
    expect(await started).toBe(CONV);
    await chatTurnsSettled();
    expect(chatLiveOf(WS, NEW_CHAT)).toBeNull();
    expect(chatLiveOf(WS, CONV)).toBeNull();
    const read = cachedConversation(queryClient);
    expect(read?.conversation.title).toBe('What is the contract deadline?');
    expect(read?.conversation.messages.map((message) => [message.id, message.role])).toEqual([
      [sent[0]?.body.messageId, 'user'],
      [ANSWER, 'assistant'],
    ]);
  });

  it('[web-api:chat-adjustments-first-question] during the answer, the live one belongs to the conversation (not to new), and stopping counts by the id', async () => {
    const sent = fakeServer([holdsStream, conversationReply('stopped')]);
    const queryClient = new QueryClient();
    const actions = chatActionsFor(queryClient, WS, OWNER);
    expect(await actions.send(null, 'What is the deadline?')).toBe(CONV);
    await vi.waitFor(() => { expect(chatLiveOf(WS, CONV)?.answer?.markdown).toBe('O pra'); });
    expect(chatLiveOf(WS, CONV)?.question?.id).toBe(sent[0]?.body.messageId);
    expect(chatLiveOf(WS, NEW_CHAT)).toBeNull();
    await actions.stop(CONV);
    await chatTurnsSettled();
    expect(sent[0]?.signal?.aborted).toBe(true);
    expect(cachedConversation(queryClient)?.conversation.messages.filter((message) => message.id === ANSWER)).toHaveLength(1);
  });

  it('[web-api:chat-adjustments-first-question] the refusal before the start keeps the question and the pending in new; "Try again" resends the same messageId to the new route', async () => {
    const sent = fakeServer([serverError, answers]);
    const queryClient = new QueryClient();
    const actions = chatActionsFor(queryClient, WS, OWNER);
    actions.addContext({ kind: 'task', id: TASK_ID, label: 'Review contract' });
    expect(await actions.send(null, 'What is the deadline?')).toBeNull();
    await chatTurnsSettled();
    const waiting = chatLiveOf(WS, NEW_CHAT);
    expect(waiting?.failure).toEqual({ kind: 'retry', reason: 'network' });
    expect(waiting?.pending).toMatchObject({ messageId: sent[0]?.body.messageId, text: 'What is the deadline?' });
    expect(waiting?.question?.markdown).toBe('What is the deadline?');
    expect(queryClient.getQueryData(queryKeys.chatConversation(WS, CONV))).toBeUndefined();

    const startedIn: string[] = [];
    expect(await actions.retry(null, (id) => startedIn.push(id))).toEqual({ ok: true });
    await vi.waitFor(() => { expect(startedIn).toEqual([CONV]); });
    await chatTurnsSettled();
    expect(sent.map((request) => request.url)).toEqual([FIRST_URL, FIRST_URL]);
    expect(sent[1]?.body).toEqual(sent[0]?.body);
    expect(sent[1]?.body.context).toEqual([{ kind: 'task', id: TASK_ID }]);
    expect(chatLiveOf(WS, NEW_CHAT)).toBeNull();
    expect(cachedConversation(queryClient)?.conversation.messages.map((message) => message.id)).toEqual([sent[0]?.body.messageId, ANSWER]);
    expect(await actions.retry(null)).toMatchObject({ ok: false });
  });

  it('[web-api:chat-adjustments-first-question] stopping before the start keeps the question and the pending in new; the resend uses the same messageId', async () => {
    const hangs: Reply = (request) =>
      new Promise((_, reject) => {
        request.signal?.addEventListener('abort', () => {
          reject(new DOMException('Stopped', 'AbortError'));
        });
      });
    const sent = fakeServer([hangs, answers]);
    const actions = chatActionsFor(new QueryClient(), WS, OWNER);
    const first = actions.send(null, 'What is the deadline?');
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    await actions.stop(NEW_CHAT);
    expect(await first).toBeNull();
    await chatTurnsSettled();
    expect(chatLiveOf(WS, NEW_CHAT)).toMatchObject({ failure: { kind: 'retry', reason: 'interrupted' }, pending: { messageId: sent[0]?.body.messageId } });
    expect(chatLiveOf(WS, NEW_CHAT)?.question?.markdown).toBe('What is the deadline?');
    await actions.retry(null);
    await chatTurnsSettled();
    expect(sent[1]?.url).toBe(FIRST_URL);
    expect(sent[1]?.body.messageId).toBe(sent[0]?.body.messageId);
    expect(chatLiveOf(WS, NEW_CHAT)).toBeNull();
  });

  it('[web-api:chat-adjustments-first-question] with the panel on new, new shows the conversation that was born until the panel follows it', async () => {
    fakeServer([answers]);
    const actions = chatActionsFor(new QueryClient(), WS, OWNER);
    actions.rememberOpened(NEW_CHAT);
    expect(await actions.send(null, 'What is the deadline?')).toBe(CONV);
    await chatTurnsSettled();
    expect(chatShownId(WS, NEW_CHAT)).toBe(CONV);
    actions.rememberOpened(CONV);
    expect(chatShownId(WS, NEW_CHAT)).toBe(NEW_CHAT);
  });

  it('[web-api:chat-adjustments-first-question] whoever opens another conversation before the start goes back to an empty new one, and the next question creates another conversation', async () => {
    const OTHER = '019a0000-0000-7000-8000-0000000000ff';
    const held = gate(answers);
    const sent = fakeServer([held.held, answers]);
    const actions = chatActionsFor(new QueryClient(), WS, OWNER);
    actions.rememberOpened(NEW_CHAT);
    const started = actions.send(null, 'What is the deadline?');
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    actions.rememberOpened(OTHER);
    held.open();
    expect(await started).toBeNull();
    await chatTurnsSettled();
    actions.rememberOpened(NEW_CHAT);
    expect(chatShownId(WS, NEW_CHAT)).toBe(NEW_CHAT);
    await actions.send(null, 'And the value?');
    await chatTurnsSettled();
    expect(sent.map((request) => request.url)).toEqual([FIRST_URL, FIRST_URL]);
  });

  it('[web-api:chat-adjustments-first-question] closing the panel before the start neither reopens it nor leaves new pointing at the conversation', async () => {
    const held = gate(answers);
    const sent = fakeServer([held.held, answers]);
    const actions = chatActionsFor(new QueryClient(), WS, OWNER);
    actions.rememberOpened(NEW_CHAT);
    const started = actions.send(null, 'What is the deadline?');
    await vi.waitFor(() => { expect(sent).toHaveLength(1); });
    actions.rememberClosed();
    held.open();
    expect(await started).toBeNull();
    await chatTurnsSettled();
    expect(chatShownId(WS, NEW_CHAT)).toBe(NEW_CHAT);
    actions.rememberOpened(NEW_CHAT);
    await actions.send(null, 'And the value?');
    await chatTurnsSettled();
    expect(sent.map((request) => request.url)).toEqual([FIRST_URL, FIRST_URL]);
  });
});

const seqId = (seq: number) => `019a0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;

function pagedServer(state: { total: number }) {
  const reads: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://local');
    if (init?.method === 'PUT') {
      return Promise.resolve(new Response(JSON.stringify({ messageId: seqId(2), feedback: { rating: 'up', reason: null, note: null } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    reads.push(`${url.pathname}${url.search}`);
    const before = Number(url.searchParams.get('before')?.slice(1) ?? String(state.total + 1));
    const first = Math.max(1, before - 100);
    const messages = Array.from({ length: before - first }, (_, index) => {
      const seq = first + index;
      return seq % 2 === 1
        ? { id: seqId(seq), role: 'user', status: null, markdown: `Question ${String(seq)}`, createdAt: AT, feedback: null }
        : { id: seqId(seq), role: 'assistant', status: 'done', markdown: `Answer ${String(seq)}`, createdAt: AT, feedback: null };
    });
    const body = { id: CONV, title: 'Long', selection: null, earlierCursor: first === 1 ? null : `s${String(first)}`, messages };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  });
  return reads;
}

describe('the conversation and history pages through the API', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    apiChat().actions.reset();
  });

  const seqsOf = (queryClient: QueryClient) => cachedConversation(queryClient)?.conversation.messages.map((message) => Number(message.id.slice(-12))) ?? [];
  const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

  it('[web-api:chat-adjustments-previous-messages] the earlier ones come in at the top; rereading with the larger conversation leaves no gap and no duplicate', async () => {
    const server = { total: 250 };
    const reads = pagedServer(server);
    const queryClient = new QueryClient();
    const observer = new InfiniteQueryObserver(queryClient, conversationQuery(WS, CONV));
    await observer.refetch();
    expect(seqsOf(queryClient)).toEqual(span(151, 250));
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    expect(seqsOf(queryClient)).toEqual(span(51, 250));
    expect(reads.at(-1)).toBe(`/api/workspaces/${WS}/chat/conversations/${CONV}?before=s151`);
    server.total = 252;
    await observer.refetch();
    expect(seqsOf(queryClient)).toEqual(span(53, 252));
    await observer.fetchNextPage();
    expect(seqsOf(queryClient)).toEqual(span(1, 252));
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
  });

  it('[web-api:chat-adjustments-previous-messages] with the earlier ones loaded, the final message and the rating keep writing to the cache', async () => {
    const server = { total: 150 };
    pagedServer(server);
    const queryClient = new QueryClient();
    const observer = new InfiniteQueryObserver(queryClient, conversationQuery(WS, CONV));
    await observer.refetch();
    await observer.fetchNextPage();
    expect(seqsOf(queryClient)).toEqual(span(1, 150));
    const actions = chatActionsFor(queryClient, WS, OWNER);
    expect(await actions.rate(CONV, seqId(2), { rating: 'up' })).toEqual({ ok: true });
    expect(cachedConversation(queryClient)?.conversation.messages[1]?.feedback).toEqual({ rating: 'up' });
    fakeServer([answers]);
    await actions.send(CONV, 'And now?');
    await chatTurnsSettled();
    const read = cachedConversation(queryClient);
    expect(read?.conversation.messages).toHaveLength(152);
    expect(read?.conversation.messages.at(-1)).toMatchObject({ id: ANSWER, status: 'done', markdown: 'The deadline is Friday.' });
    expect(read?.conversation.messages[0]?.id).toBe(seqId(1));
  });

  it('[web-api:chat-adjustments-history-pages] the history reads the next page through nextCursor and joins without repeating', async () => {
    const summary = (n: number) => ({ id: seqId(n), title: `Chat ${String(n)}`, updatedAt: AT, preview: '' });
    const reads: string[] = [];
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://local');
      reads.push(`${url.pathname}${url.search}`);
      const page = url.searchParams.get('cursor') === null ? { items: Array.from({ length: 50 }, (_, index) => summary(index + 1)), nextCursor: 'after-50' } : { items: [summary(50), summary(51)], nextCursor: null };
      return Promise.resolve(new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    });
    const queryClient = new QueryClient();
    const observer = new InfiniteQueryObserver(queryClient, historyQuery(WS));
    await observer.refetch();
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    expect(reads).toEqual([`/api/workspaces/${WS}/chat/conversations`, `/api/workspaces/${WS}/chat/conversations?cursor=after-50`]);
    const items = historyItemsOf(observer.getCurrentResult().data);
    expect(items).toHaveLength(51);
    expect(new Set(items.map((item) => item.id)).size).toBe(51);
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
  });
});

const EDIT_ID = '019a0000-0000-7000-8000-000000000e01';
const EDIT_TASK = '019a0000-0000-7000-8000-000000000e02';
const apiEdit = { editId: EDIT_ID, taskId: EDIT_TASK, ref: 'TASK-12', title: 'Review the contract', changes: [{ field: 'status' as const, label: 'Status', before: 'To do', after: 'In progress' }], state: 'applied' as const };
const undoUrl = `/api/workspaces/${WS}/chat/conversations/${CONV}/messages/${ANSWER}/edits/${EDIT_ID}/undo`;

function fakeUndo(...replies: { status: number; body: unknown }[]) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, body: init?.body });
    const reply = replies.shift();
    return reply === undefined ? Promise.reject(new Error('unexpected request')) : Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } }));
  });
  return calls;
}

const keysOf = (spy: MockInstance<QueryClient['invalidateQueries']>) => spy.mock.calls.map((call) => call[0]?.queryKey);

describe('[web-api:chat-usage-and-export] the end of the answer re-reads the usage and, if it edited, the tasks', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    apiChat().actions.reset();
    vi.unstubAllGlobals();
  });

  const toolEvent = (kind: 'search' | 'write'): ChatStreamEvent => ({ type: 'tool', call: { id: `t-${kind}`, kind, label: kind === 'write' ? 'Edited TASK-12' : 'Searched "deadline" in tasks', status: 'done', resultCount: null } });

  it('[web-api:chat-usage-and-export] the completed answer with no edit re-reads the conversation, the history, the catalog and the usage, and no task', async () => {
    fakeServer([(request) => Promise.resolve(sse([frame(startOf(request)), frame(toolEvent('search')), frame({ type: 'delta', text: 'The deadline' }), frame(doneEvent)], request.signal))]);
    const { queryClient, actions } = apiChat();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await actions.send(CONV, 'What is the deadline?');
    await chatTurnsSettled();
    expect(keysOf(spy)).toEqual([queryKeys.chatConversation(WS, CONV), queryKeys.chatConversations(WS), queryKeys.chatProviders(WS), queryKeys.chatUsage(WS, CONV)]);
  });

  it('[web-api:chat-usage-and-export] the answer that edited a task also re-reads the lists, the tasks, "My work", the searches, the hierarchy and the favorites', async () => {
    const editedDone: ChatStreamEvent = { type: 'done', message: { id: ANSWER, role: 'assistant', status: 'done', markdown: 'I changed it.', createdAt: AT, toolCalls: [{ id: 't-write', kind: 'write', label: 'Edited TASK-12', status: 'done', resultCount: null }], model: 'fake-chat', feedback: null } };
    fakeServer([(request) => Promise.resolve(sse([frame(startOf(request)), frame(toolEvent('write')), frame({ type: 'delta', text: 'I changed' }), frame(editedDone)], request.signal))]);
    const { queryClient, actions } = apiChat();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await actions.send(CONV, 'Change TASK-12 to In progress');
    await chatTurnsSettled();
    const keys = keysOf(spy);
    expect(keys).toContainEqual(queryKeys.chatUsage(WS, CONV));
    for (const key of [queryKeys.lists(WS), queryKeys.tasks(WS), queryKeys.myWorkAll(WS), queryKeys.searches(WS), queryKeys.hierarchy(WS), queryKeys.favorites(WS)]) expect(keys).toContainEqual(key);
  });

  it('[web-api:chat-usage-and-export] the answer refused before it started spent nothing: the usage is not re-read', async () => {
    fakeServer([serverError]);
    const { queryClient, actions } = apiChat();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await actions.send(CONV, 'What is the deadline?');
    await chatTurnsSettled();
    expect(keysOf(spy)).not.toContainEqual(queryKeys.chatUsage(WS, CONV));
  });
});

describe('[web-api:chat-edit-undo] undoing the edit and exporting in API mode', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function cacheWithEdit(queryClient: QueryClient) {
    const read: ConversationRead = {
      conversation: { id: CONV, title: 'T', messages: [{ id: ANSWER, role: 'assistant', markdown: 'I changed it.', createdAt: AT, edits: [{ ...apiEdit }] }] },
      selection: null,
      earlierCursor: null,
      failures: {},
    };
    queryClient.setQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV), singlePage(read));
    return () => readOfPages(queryClient.getQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV)))?.conversation.messages[0]?.edits?.[0]?.state;
  }

  it('[web-api:chat-edit-undo] undo calls the route, sets the card to "undone" right away, and re-reads the conversation and what an edit changes', async () => {
    const calls = fakeUndo({ status: 200, body: { edit: { ...apiEdit, state: 'undone' } } });
    const queryClient = new QueryClient();
    const stateOf = cacheWithEdit(queryClient);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    expect(stateOf()).toBe('applied');
    expect(await chatActionsFor(queryClient, WS, OWNER).undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: true, notice: null });
    expect(calls).toEqual([{ url: undoUrl, body: undefined }]);
    expect(stateOf()).toBe('undone');
    const keys = keysOf(spy);
    expect(keys).toContainEqual(queryKeys.chatConversation(WS, CONV));
    expect(keys).toContainEqual(queryKeys.tasks(WS));
    expect(keys).toContainEqual(queryKeys.myWorkAll(WS));
    expect(keys).toContainEqual(queryKeys.lists(WS));
  });

  it('[web-api:chat-edit-undo] the notice about the next occurrence goes back to the toast: archived together or kept because it changed', async () => {
    const occurrence = { taskId: '019a0000-0000-7000-8000-000000000e03', ref: 'TASK-13', title: 'Review the contract', outcome: 'archived' as const };
    fakeUndo({ status: 200, body: { edit: { ...apiEdit, state: 'undone', occurrence } } }, { status: 200, body: { edit: { ...apiEdit, state: 'undone', occurrence: { ...occurrence, outcome: 'kept' } } } });
    const actions = chatActionsFor(new QueryClient(), WS, OWNER);
    expect(await actions.undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: true, notice: 'The next occurrence TASK-13, created by this edit, was archived.' });
    expect(await actions.undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: true, notice: 'The next occurrence TASK-13 changed after it was created and was kept.' });
  });

  it('[web-api:chat-edit-undo] the failure does not touch the card nor re-read anything: changed afterward, not found and another failure with the trace', async () => {
    fakeUndo(
      { status: 422, body: { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['editId'], code: 'edit_changed_after' }] } } } },
      { status: 404, body: { error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'task' } } } },
      { status: 409, body: { error: { code: 'conflict', message: 'x', traceId: TRACE } } },
    );
    const queryClient = new QueryClient();
    const stateOf = cacheWithEdit(queryClient);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const actions = chatActionsFor(queryClient, WS, OWNER);
    expect(await actions.undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: false, reason: 'changed-after' });
    expect(await actions.undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(stateOf()).toBe('applied');
    expect(spy).not.toHaveBeenCalled();
  });

  it('[web-api:chat-edit-undo] the 401 leads to the expired session, and a network that did not answer leads to the unavailable server; without a workspace it fails without asking', async () => {
    const routes: string[] = [];
    const queryClient = createAppQueryClient((route) => routes.push(route), () => undefined);
    queryClient.setQueryData(queryKeys.me, { id: 'u' });
    fakeUndo({ status: 401, body: { error: { code: 'unauthenticated', message: 'x', traceId: TRACE } } });
    expect(await chatActionsFor(queryClient, WS, OWNER).undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(routes).toEqual(['/state/session-expired']);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
    expect(await chatActionsFor(queryClient, WS, OWNER).undoEdit(CONV, ANSWER, EDIT_ID)).toMatchObject({ ok: false, reason: 'failed' });
    expect(routes.at(-1)).toBe('/state/server-unavailable');
    vi.stubGlobal('fetch', () => Promise.reject(new Error('should not request')));
    expect(await chatActionsFor(queryClient, null, OWNER).undoEdit(CONV, ANSWER, EDIT_ID)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });

  it('[web-api:chat-usage-and-export] export opens the route\'s address as a download, without fetch; without a workspace it does nothing', () => {
    const links: { href: string; download: string; clicked: boolean }[] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const link = { href: '', download: 'x', rel: '', hidden: false, clicked: false, click: () => { link.clicked = true; }, remove: () => undefined };
        links.push(link);
        return link;
      },
      body: { append: () => undefined },
    });
    vi.stubGlobal('fetch', () => Promise.reject(new Error('the download does not go through fetch')));
    chatActionsFor(new QueryClient(), WS, OWNER).exportConversation(CONV);
    expect(links.map(({ href, download, clicked }) => ({ href, download, clicked }))).toEqual([{ href: `/api/workspaces/${WS}/chat/conversations/${CONV}/export?format=md`, download: '', clicked: true }]);
    chatActionsFor(new QueryClient(), null, OWNER).exportConversation(CONV);
    expect(links).toHaveLength(1);
  });
});
