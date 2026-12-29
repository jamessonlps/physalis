import type { ChatConversationSummary, ChatFeedback, ChatMessageData, ChatPageLoadState, ChatProposalOutcome, ChatTaskEditItem, ChatDocActionItem, ChatDocEditItem, ChatStructureActionItem, ScreenState } from '@physalis/ui';
import type { InfiniteData } from '@tanstack/react-query';

import type { ConversationPage, ConversationRead } from './chat';
import { overlayMessages } from '../realtime/chat-run';

export type ConversationPages = InfiniteData<ConversationRead | null>;

export type HistoryPages = InfiniteData<ConversationPage>;

export function singlePage(read: ConversationRead | null): ConversationPages {
  return { pages: [read], pageParams: [null] };
}

export function earlierParamOf(page: ConversationRead | null): string | undefined {
  return page?.earlierCursor ?? undefined;
}

export function moreParamOf(page: ConversationPage): string | undefined {
  return page.nextCursor ?? undefined;
}

export function readOfPages(data: ConversationPages | undefined): ConversationRead | null | undefined {
  const latest = data?.pages[0];
  if (data === undefined || latest === undefined) return undefined;
  if (latest === null) return null;
  const pages = data.pages.filter((page): page is ConversationRead => page !== null);
  const seen = new Set<string>();
  let messages: ChatMessageData[] = [];
  let failures: ConversationRead['failures'] = {};
  for (const page of pages) {
    const fresh = page.conversation.messages.filter((message) => !seen.has(message.id));
    for (const message of fresh) seen.add(message.id);
    messages = [...fresh, ...messages];
    failures = { ...page.failures, ...failures };
  }
  return { ...latest, conversation: { ...latest.conversation, messages }, earlierCursor: pages.at(-1)?.earlierCursor ?? null, failures };
}

export function hasEarlierPages(data: ConversationPages | undefined): boolean {
  return readOfPages(data)?.earlierCursor != null;
}

function mapPages(data: ConversationPages | undefined, update: (page: ConversationRead, index: number) => ConversationRead): ConversationPages | undefined {
  if (data === undefined) return undefined;
  return { ...data, pages: data.pages.map((page, index) => (page === null ? null : update(page, index))) };
}

export function withFinalMessages(data: ConversationPages | undefined, updates: readonly (ChatMessageData | null)[]): ConversationPages | undefined {
  return mapPages(data, (page, index) => (index === 0 ? { ...page, conversation: { ...page.conversation, messages: overlayMessages(page.conversation.messages, updates) } } : page));
}

export function withLatestPage(data: ConversationPages | undefined, read: ConversationRead): ConversationPages {
  if (data === undefined || data.pages.length === 0) return singlePage(read);
  return { ...data, pages: [read, ...data.pages.slice(1)] };
}

export function withPageFeedback(data: ConversationPages | undefined, messageId: string, feedback: ChatFeedback | null): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: { ...page.conversation, messages: page.conversation.messages.map((message) => (message.id === messageId ? { ...message, feedback } : message)) },
  }));
}

export function withPageProposalOutcome(data: ConversationPages | undefined, messageId: string, proposalId: string, outcome: ChatProposalOutcome): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: {
      ...page.conversation,
      messages: page.conversation.messages.map((message) =>
        message.id === messageId && message.proposal?.proposalId === proposalId ? { ...message, proposal: { ...message.proposal, outcome } } : message,
      ),
    },
  }));
}

export function withPageEdit(data: ConversationPages | undefined, messageId: string, edit: ChatTaskEditItem): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: {
      ...page.conversation,
      messages: page.conversation.messages.map((message) =>
        message.id === messageId && message.edits !== undefined ? { ...message, edits: message.edits.map((item) => (item.editId === edit.editId ? edit : item)) } : message,
      ),
    },
  }));
}

export function withPageDocAction(data: ConversationPages | undefined, messageId: string, action: ChatDocActionItem): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: {
      ...page.conversation,
      messages: page.conversation.messages.map((message) =>
        message.id === messageId && message.docActions !== undefined
          ? { ...message, docActions: message.docActions.map((item) => (item.actionId === action.actionId ? action : item)) }
          : message,
      ),
    },
  }));
}

export function withPageDocEdit(data: ConversationPages | undefined, messageId: string, edit: ChatDocEditItem): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: {
      ...page.conversation,
      messages: page.conversation.messages.map((message) =>
        message.id === messageId && message.docEdits !== undefined
          ? { ...message, docEdits: message.docEdits.map((item) => (item.editId === edit.editId ? edit : item)) }
          : message,
      ),
    },
  }));
}

export function withPageStructureAction(data: ConversationPages | undefined, messageId: string, action: ChatStructureActionItem): ConversationPages | undefined {
  return mapPages(data, (page) => ({
    ...page,
    conversation: {
      ...page.conversation,
      messages: page.conversation.messages.map((message) =>
        message.id === messageId && message.structureActions !== undefined
          ? { ...message, structureActions: message.structureActions.map((item) => (item.actionId === action.actionId ? action : item)) }
          : message,
      ),
    },
  }));
}

export function withPageTitle(data: ConversationPages | undefined, title: string): ConversationPages | undefined {
  return mapPages(data, (page) => ({ ...page, conversation: { ...page.conversation, title } }));
}

export function historyItemsOf(data: HistoryPages | undefined): ChatConversationSummary[] {
  const seen = new Set<string>();
  const items: ChatConversationSummary[] = [];
  for (const page of data?.pages ?? []) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

export interface PagedQueryState {
  status: 'pending' | 'error' | 'success';
  hasData: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
}

export function pagedScreenState(query: PagedQueryState): ScreenState {
  if (query.hasData && (query.status === 'success' || query.isFetchNextPageError)) return 'ready';
  return query.status === 'pending' ? 'loading' : query.status === 'error' ? 'error' : 'ready';
}

export function nextPageState(query: PagedQueryState): ChatPageLoadState {
  if (query.isFetchingNextPage) return 'loading';
  return query.isFetchNextPageError ? 'error' : 'idle';
}
