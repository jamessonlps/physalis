import type { ChatConversationSummary, ChatMessageData, ChatTaskEditItem } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import type { ConversationRead } from './chat';
import {
  earlierParamOf,
  hasEarlierPages,
  historyItemsOf,
  moreParamOf,
  nextPageState,
  pagedScreenState,
  readOfPages,
  singlePage,
  withFinalMessages,
  withLatestPage,
  withPageEdit,
  withPageFeedback,
  withPageTitle,
  type ConversationPages,
  type HistoryPages,
} from './chat-pages';

const AT = '2026-11-19T12:00:00.000Z';
const CONV = '019a0000-0000-7000-8000-000000000c01';

const message = (seq: number, role: 'user' | 'assistant' = seq % 2 === 1 ? 'user' : 'assistant'): ChatMessageData => ({
  id: `m-${String(seq)}`,
  role,
  markdown: `Message ${String(seq)}`,
  createdAt: AT,
  ...(role === 'assistant' ? { status: 'done' as const, feedback: null } : {}),
});

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => message(from + index));

function page(from: number, to: number, extra: Partial<ConversationRead> = {}): ConversationRead {
  return {
    conversation: { id: CONV, title: 'Deadlines', messages: range(from, to) },
    selection: null,
    earlierCursor: from === 1 ? null : `before-${String(from)}`,
    failures: {},
    ...extra,
  };
}

const pagesOf = (...pages: (ConversationRead | null)[]): ConversationPages => ({ pages, pageParams: pages.map((_, index) => (index === 0 ? null : `p${String(index)}`)) });
const ids = (read: ConversationRead | null | undefined) => read?.conversation.messages.map((item) => item.id) ?? [];
const summary = (id: string): ChatConversationSummary => ({ id, title: `Chat ${id}`, updatedAt: AT, preview: '' });

describe('[web-api:chat-adjustments-previous-messages] a conversation’s messages by pages', () => {
  it('[web-api:chat-adjustments-previous-messages] the earlier ones go to the top, in order, with the cursor of the oldest page', () => {
    const latest = page(101, 200, { selection: { providerId: 'fake', modelId: 'fake-chat' }, failures: { 'm-200': { code: 'timeout', providerId: 'fake' } } });
    const older = page(1, 100, { failures: { 'm-2': { code: 'internal', providerId: 'fake' } } });
    const read = readOfPages(pagesOf(latest, older));
    expect(ids(read)).toEqual(range(1, 200).map((item) => item.id));
    expect(read).toMatchObject({ selection: { providerId: 'fake', modelId: 'fake-chat' }, earlierCursor: null, conversation: { title: 'Deadlines' } });
    expect(read?.failures).toEqual({ 'm-2': { code: 'internal', providerId: 'fake' }, 'm-200': { code: 'timeout', providerId: 'fake' } });
    expect(hasEarlierPages(pagesOf(latest, older))).toBe(false);
    expect(hasEarlierPages(pagesOf(latest))).toBe(true);
    expect(earlierParamOf(latest)).toBe('before-101');
    expect(earlierParamOf(older)).toBeUndefined();
    expect(earlierParamOf(null)).toBeUndefined();
  });

  it('[web-api:chat-adjustments-previous-messages] rereading with the larger conversation leaves no gap and no duplicate; the same message on two pages keeps the newer one', () => {
    const grown = pagesOf(page(103, 202), page(3, 102));
    expect(ids(readOfPages(grown))).toEqual(range(3, 202).map((item) => item.id));
    const overlapping = pagesOf(page(150, 250, { conversation: { id: CONV, title: 'Deadlines', messages: [{ ...message(150), markdown: 'New' }, ...range(151, 250)] } }), page(50, 150));
    const merged = readOfPages(overlapping);
    expect(ids(merged)).toEqual(range(50, 250).map((item) => item.id));
    expect(merged?.conversation.messages.find((item) => item.id === 'm-150')?.markdown).toBe('New');
  });

  it('[web-api:chat-adjustments-previous-messages] the final message, the rating and the title keep writing to the cache, on any page', () => {
    const data = pagesOf(page(101, 200), page(1, 100));
    const final = { ...message(202), markdown: 'Final answer' };
    const withFinal = withFinalMessages(data, [message(201), final, null]);
    expect(ids(readOfPages(withFinal)).slice(-3)).toEqual(['m-200', 'm-201', 'm-202']);
    expect(withFinal?.pages[1]).toBe(data.pages[1]);
    expect(ids(readOfPages(withFinalMessages(withFinal, [{ ...final, markdown: 'Swapped' }])))).toHaveLength(202);

    const rated = withPageFeedback(data, 'm-2', { rating: 'down', reason: 'outdated' });
    expect(readOfPages(rated)?.conversation.messages[1]?.feedback).toEqual({ rating: 'down', reason: 'outdated' });
    expect(readOfPages(withPageFeedback(rated, 'm-2', null))?.conversation.messages[1]?.feedback).toBeNull();
    expect(readOfPages(withPageTitle(data, 'Week'))?.conversation.title).toBe('Week');
    expect(withPageTitle(data, 'Week')?.pages.map((item) => item?.conversation.title)).toEqual(['Week', 'Week']);

    const confirmed = page(101, 200);
    const replaced = withLatestPage(data, confirmed);
    expect(replaced.pages).toEqual([confirmed, data.pages[1]]);
    expect(withLatestPage(undefined, confirmed)).toEqual(singlePage(confirmed));
    expect(withLatestPage({ pages: [], pageParams: [] }, confirmed)).toEqual(singlePage(confirmed));
  });

  it('[web-api:chat-adjustments-previous-messages] without pages it is undefined; a conversation that does not exist is null; an earlier page that disappeared is ignored', () => {
    expect(readOfPages(undefined)).toBeUndefined();
    expect(readOfPages({ pages: [], pageParams: [] })).toBeUndefined();
    expect(readOfPages(singlePage(null))).toBeNull();
    expect(ids(readOfPages(pagesOf(page(101, 200), null)))).toHaveLength(100);
    expect(withFinalMessages(undefined, [message(1)])).toBeUndefined();
    expect(withFinalMessages(singlePage(null), [message(1)])).toEqual(singlePage(null));
    expect(hasEarlierPages(undefined)).toBe(false);
  });
});

describe('[web-api:chat-adjustments-history-pages] the history by pages', () => {
  it('[web-api:chat-adjustments-history-pages] the pages join in order without repeating a conversation, and the cursor says whether there is more', () => {
    const first = { items: [summary('a'), summary('b'), summary('c')], nextCursor: 'after-c' };
    const second = { items: [summary('c'), summary('d')], nextCursor: null };
    const data: HistoryPages = { pages: [first, second], pageParams: [null, 'after-c'] };
    expect(historyItemsOf(data).map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(historyItemsOf(undefined)).toEqual([]);
    expect(moreParamOf(first)).toBe('after-c');
    expect(moreParamOf(second)).toBeUndefined();
  });

  it('[web-api:chat-adjustments-history-pages] the next page’s error does not knock down the ones already loaded: the list stays ready and the error stays on the button', () => {
    const loaded = { status: 'success' as const, hasData: true, isFetchingNextPage: false, isFetchNextPageError: false };
    expect(pagedScreenState(loaded)).toBe('ready');
    expect(nextPageState(loaded)).toBe('idle');
    expect(nextPageState({ ...loaded, isFetchingNextPage: true })).toBe('loading');
    const nextFailed = { ...loaded, status: 'error' as const, isFetchNextPageError: true };
    expect(pagedScreenState(nextFailed)).toBe('ready');
    expect(nextPageState(nextFailed)).toBe('error');
    expect(pagedScreenState({ ...loaded, status: 'error', hasData: false })).toBe('error');
    expect(pagedScreenState({ ...loaded, status: 'error' })).toBe('error');
    expect(pagedScreenState({ ...loaded, status: 'pending', hasData: false })).toBe('loading');
    expect(pagedScreenState({ ...loaded, hasData: false })).toBe('ready');
  });
});

describe('[web:chat-edit-mock] Brain’s edit in the conversation’s cache', () => {
  const edit = (editId: string, state: ChatTaskEditItem['state']): ChatTaskEditItem => ({
    editId,
    taskId: `t-${editId}`,
    ref: 'TASK-12',
    title: 'Review it',
    changes: [{ field: 'status', label: 'Status', before: 'To do', after: 'In progress' }],
    state,
  });

  it('[web:chat-edit-mock] the undone edit swaps only its own card, in the right answer and on any page', () => {
    const withEdits = { ...message(4), edits: [edit('e1', 'applied'), edit('e2', 'applied')] };
    const older = { ...page(1, 4), conversation: { id: CONV, title: 'Deadlines', messages: [message(1), message(2), message(3), withEdits] } };
    const data = pagesOf(page(5, 8), older);
    const undone = readOfPages(withPageEdit(data, 'm-4', edit('e2', 'undone')));
    expect(undone?.conversation.messages.find((item) => item.id === 'm-4')?.edits?.map((item) => item.state)).toEqual(['applied', 'undone']);
    expect(readOfPages(withPageEdit(data, 'm-6', edit('e2', 'undone')))?.conversation.messages.find((item) => item.id === 'm-6')).not.toHaveProperty('edits');
    expect(withPageEdit(undefined, 'm-4', edit('e2', 'undone'))).toBeUndefined();
  });
});
