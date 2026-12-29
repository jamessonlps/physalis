import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { readOfPages, singlePage, type ConversationPages } from '../../api/workflows/chat-pages';
import { queryKeys } from '../../api/query-keys/index';
import { chatProposalActionsFor } from '../api-areas/chat';
import * as chatStore from './chat-store';
import { proposalTitlesOf } from './chat-proposal';
import { createAppQueryClient } from '../query-client';
import { buildChatActions } from './chat';
import { getState, resetState } from './engine/store';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONV = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const PROPOSAL = '019a0000-0000-7000-8000-000000000d01';
const LIST = '019a0000-0000-7000-8000-000000000d02';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web:chat-proposal-mock] the task proposal in simulated mode', () => {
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

  async function propose(text: string, listId?: string) {
    const actions = buildChatActions();
    if (listId !== undefined) actions.addContext({ kind: 'list', id: listId, label: 'List', hint: '' });
    const send = actions.send(null, text);
    await vi.runAllTimersAsync();
    const conversationId = (await send) ?? '';
    const message = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.role === 'assistant');
    return { conversationId, message };
  }

  it('[web:chat-proposal-mock] "create tasks: A; B" answers with the propose pill and the pending card, with the context\'s list suggested', async () => {
    const list = getState().lists[0]?.id ?? '';
    const { message } = await propose('Create tasks: Buy coffee; Call the bank', list);
    expect(message?.toolCalls).toEqual([{ id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 }]);
    expect(message?.markdown).toBe('I proposed 2 tasks. Check and accept them in the conversation.');
    expect(message?.proposal).toMatchObject({ listId: list, outcome: null, tasks: [{ title: 'Buy coffee' }, { title: 'Call the bank' }] });
  });

  it('[web:chat-proposal-mock] the titles: without ":" or with nothing after it, they are three sample tasks; a single one is singular; an ordinary question proposes nothing', () => {
    expect(proposalTitlesOf('create tasks')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    expect(proposalTitlesOf('create tasks: ;  ; ')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    expect(proposalTitlesOf('Create tasks: Only one')).toEqual(['Only one']);
    expect(proposalTitlesOf(`create tasks: ${Array.from({ length: 25 }, (_, i) => `T${String(i)}`).join(';')}`)).toHaveLength(20);
    expect(proposalTitlesOf("What's due?")).toBeNull();
  });

  it('[web:chat-proposal-mock] the answer with one task says "task" in the singular', async () => {
    const { message } = await propose('create tasks: Only one');
    expect(message?.markdown).toBe('I proposed 1 task. Check and accept it in the conversation.');
    expect(message?.proposal?.listId).toBeNull();
  });

  it('[web:chat-proposal-mock] accepting creates only the chosen tasks in the list, with the refs in the outcome; accepting again is "already decided"', async () => {
    const list = getState().lists[0]?.id ?? '';
    const before = Object.keys(getState().tasks).length;
    const { conversationId, message } = await propose('create tasks: Buy coffee; Call the bank', list);
    const proposalId = message?.proposal?.proposalId ?? '';
    const messageId = message?.id ?? '';

    expect(chatStore.acceptProposal(conversationId, messageId, proposalId, { listId: list, taskIndexes: [1] })).toBe('ok');
    const created = Object.values(getState().tasks).filter((task) => task.title === 'Call the bank');
    expect(created).toHaveLength(1);
    expect(created[0]?.listId).toBe(list);
    expect(Object.keys(getState().tasks)).toHaveLength(before + 1);
    expect(Object.values(getState().tasks).some((task) => task.title === 'Buy coffee')).toBe(false);
    const outcome = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.id === messageId)?.proposal?.outcome;
    expect(outcome).toEqual({ state: 'accepted', listId: list, tasks: [{ id: created[0]?.id, ref: created[0]?.ref, title: 'Call the bank' }] });

    expect(chatStore.acceptProposal(conversationId, messageId, proposalId, { listId: list, taskIndexes: [0] })).toBe('decided');
    expect(chatStore.discardProposal(conversationId, messageId, proposalId)).toBe('decided');
    expect(Object.keys(getState().tasks)).toHaveLength(before + 1);
  });

  it('[web:chat-proposal-mock] discarding marks the proposal and creates nothing; a proposal or list that do not exist are "not found"', async () => {
    const list = getState().lists[0]?.id ?? '';
    const before = Object.keys(getState().tasks).length;
    const { conversationId, message } = await propose('create tasks: A; B');
    const proposalId = message?.proposal?.proposalId ?? '';
    const messageId = message?.id ?? '';

    expect(chatStore.acceptProposal(conversationId, messageId, proposalId, { listId: 'list-that-does-not-exist', taskIndexes: [0] })).toBe('not-found');
    expect(chatStore.acceptProposal(conversationId, messageId, 'another', { listId: list, taskIndexes: [0] })).toBe('not-found');
    expect(chatStore.discardProposal(conversationId, 'other-message', proposalId)).toBe('not-found');
    expect(chatStore.discardProposal(conversationId, messageId, proposalId)).toBe('ok');
    const outcome = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.id === messageId)?.proposal?.outcome;
    expect(outcome).toEqual({ state: 'discarded', listId: null, tasks: [] });
    expect(Object.keys(getState().tasks)).toHaveLength(before);
  });
});

const ACCEPTED = { state: 'accepted' as const, listId: LIST, tasks: [{ id: '019a0000-0000-7000-8000-000000000d03', ref: 'TASK-41', title: 'Buy coffee' }] };
const DISCARDED = { state: 'discarded' as const, listId: null, tasks: [] };

function fakeFetch(...replies: { status: number; body: unknown }[]) {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const reply = replies.shift();
    return reply === undefined ? Promise.reject(new Error('unexpected request')) : Promise.resolve(new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } }));
  });
  return urls;
}

const errorBody = (code: string, issues: { path: (string | number)[]; code: string }[] = []) => ({ error: { code, message: 'x', traceId: TRACE, details: { issues } } });
const keys = (spy: MockInstance<QueryClient['invalidateQueries']>) => spy.mock.calls.map((call) => call[0]?.queryKey);

describe('[web:chat-proposal-api] accepting and discarding in API mode', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('[web:chat-proposal-api] accepting calls the route and re-reads the conversation, the chosen list, "My work" and the hierarchy', async () => {
    const urls = fakeFetch({ status: 200, body: { proposalId: PROPOSAL, outcome: ACCEPTED } });
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const result = await chatProposalActionsFor(queryClient, WS).accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] });
    expect(result).toEqual({ ok: true });
    expect(urls).toEqual([`/api/workspaces/${WS}/chat/conversations/${CONV}/messages/${MESSAGE}/proposals/${PROPOSAL}/accept`]);
    expect(keys(spy)).toEqual([queryKeys.chatConversation(WS, CONV), queryKeys.list(WS, LIST), queryKeys.myWorkAll(WS), queryKeys.hierarchy(WS)]);
  });

  it('[web-api:chat-proposal-outcome-instant] after success the cached message already carries the outcome, without waiting for the re-read, and the person does not see the pending card again', async () => {
    const task = { title: 'Buy coffee', description: null, dueDate: null, priority: null } as const;
    const queryClient = new QueryClient();
    const read = { conversation: { id: CONV, title: 'T', messages: [{ id: MESSAGE, role: 'assistant' as const, markdown: 'I proposed.', createdAt: '2026-11-21T12:00:00.000Z', proposal: { proposalId: PROPOSAL, listId: null, tasks: [task], outcome: null } }] }, selection: null, earlierCursor: null, failures: {} };
    const outcomeOf = () => readOfPages(queryClient.getQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV)))?.conversation.messages[0]?.proposal?.outcome;
    queryClient.setQueryData<ConversationPages>(queryKeys.chatConversation(WS, CONV), singlePage(read));
    fakeFetch({ status: 200, body: { proposalId: PROPOSAL, outcome: ACCEPTED } }, { status: 200, body: { proposalId: PROPOSAL, outcome: DISCARDED } });
    const actions = chatProposalActionsFor(queryClient, WS);
    expect(outcomeOf()).toBeNull();
    expect(await actions.accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toEqual({ ok: true });
    expect(outcomeOf()).toEqual(ACCEPTED);
    expect(await actions.discard(CONV, MESSAGE, PROPOSAL)).toEqual({ ok: true });
    expect(outcomeOf()).toEqual(DISCARDED);
  });

  it('[web:chat-proposal-api] discarding re-reads only the conversation', async () => {
    fakeFetch({ status: 200, body: { proposalId: PROPOSAL, outcome: DISCARDED } });
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    expect(await chatProposalActionsFor(queryClient, WS).discard(CONV, MESSAGE, PROPOSAL)).toEqual({ ok: true });
    expect(keys(spy)).toEqual([queryKeys.chatConversation(WS, CONV)]);
  });

  it('[web:chat-proposal-api] the failure re-reads nothing: already decided, not found, and another one with the trace', async () => {
    fakeFetch(
      { status: 422, body: errorBody('validation', [{ path: ['proposalId'], code: 'proposal_decided' }]) },
      { status: 404, body: errorBody('not_found') },
      { status: 422, body: errorBody('validation', [{ path: ['taskIndexes', 0], code: 'index_out_of_range' }]) },
    );
    const queryClient = new QueryClient();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const actions = chatProposalActionsFor(queryClient, WS);
    expect(await actions.accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toEqual({ ok: false, reason: 'decided' });
    expect(await actions.discard(CONV, MESSAGE, PROPOSAL)).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [9] })).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(spy).not.toHaveBeenCalled();
  });

  it('[web:chat-proposal-api] the 401 leads to the expired session, and a network that did not reach the server leads to the unavailable server, as the other writes do; without a workspace it fails without asking', async () => {
    const routes: string[] = [];
    const queryClient = createAppQueryClient((route) => routes.push(route), () => undefined);
    queryClient.setQueryData(queryKeys.me, { id: 'u' });
    fakeFetch({ status: 401, body: errorBody('unauthenticated') });
    const actions = chatProposalActionsFor(queryClient, WS);
    expect(await actions.discard(CONV, MESSAGE, PROPOSAL)).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(routes).toEqual(['/state/session-expired']);

    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('network')));
    const network = await chatProposalActionsFor(queryClient, WS).accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] });
    expect(network).toMatchObject({ ok: false, reason: 'failed' });
    expect(routes.at(-1)).toBe('/state/server-unavailable');

    const none = chatProposalActionsFor(queryClient, null);
    expect(await none.accept(CONV, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] })).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(await none.discard(CONV, MESSAGE, PROPOSAL)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});
