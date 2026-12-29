import { NEW_CHAT, type ChatConversation, type ChatConversationSummary } from '@physalis/ui';
import { useMemo, useSyncExternalStore } from 'react';

import * as chatStore from './chat-store';
import { downloadText } from '../../api/workflows/chat-conversation';
import { CHAT_PROVIDERS } from './seed/chat';
import type {
  ChatActions,
  ChatContextOptionsData,
  ChatData,
  ChatProposalActions,
  ChatUsageData,
  ProposalResult,
  DataHooks,
  WriteResult,
  ChatRateResult,
  UndoDocEditResult,
  UndoEditResult,
} from '../hook-types';
import { useAppState, settle, sizeLabel } from './shared';

export function buildChatActions(): ChatActions {
  const done = (): WriteResult => ({ ok: true });
  return {
    send: (conversationId, text) => settle(() => chatStore.sendQuestion(conversationId, text)),
    retry: (conversationId, onStarted) =>
      settle(() => {
        if (conversationId !== null) {
          chatStore.retryQuestion(conversationId);
          onStarted?.(conversationId);
        }
        return done();
      }),
    stop: (conversationId) =>
      settle(() => {
        chatStore.stopAnswer(conversationId);
        return done();
      }),
    rename: (id, title) =>
      settle(() => {
        chatStore.renameConversation(id, title);
        return done();
      }),
    remove: (id) =>
      settle(() => {
        chatStore.deleteConversation(id);
        return done();
      }),
    rate: (conversationId, messageId, feedback) =>
      settle((): ChatRateResult => {
        chatStore.rateAnswer(conversationId, messageId, feedback);
        return { ok: true };
      }),
    select: (selection) => {
      chatStore.setSelection(selection);
    },
    addContext: chatStore.addContext,
    removeContext: chatStore.removeContext,
    attachFiles: (conversationId, files) =>
      settle(() => {
        for (const file of files) {
          chatStore.addContext({ kind: 'file', id: `${file.name}-${String(file.size)}`, label: file.name, hint: sizeLabel(file.size) });
        }
        return conversationId ?? NEW_CHAT;
      }),
    rememberOpened: chatStore.rememberOpened,
    rememberClosed: chatStore.rememberClosed,
    reset: chatStore.resetChat,
    undoEdit: (conversationId, messageId, editId) =>
      settle((): UndoEditResult => {
        const decided = chatStore.undoEdit(conversationId, messageId, editId);
        return decided === 'ok' ? { ok: true, notice: null } : { ok: false, reason: decided };
      }),
    undoDocAction: (conversationId, messageId, actionId) =>
      settle((): UndoEditResult => (chatStore.undoDocAction(conversationId, messageId, actionId) === 'ok' ? { ok: true, notice: null } : { ok: false, reason: 'not-found' })),
    undoDocEdit: (conversationId, messageId, editId) =>
      settle((): UndoDocEditResult => (chatStore.undoDocEdit(conversationId, messageId, editId) === 'ok' ? { ok: true, notice: null } : { ok: false, reason: 'not-found' })),
    undoStructureAction: (conversationId, messageId, actionId) =>
      settle((): UndoEditResult => (chatStore.undoStructureAction(conversationId, messageId, actionId) === 'ok' ? { ok: true, notice: null } : { ok: false, reason: 'not-found' })),
    exportConversation: (conversationId) => {
      const exported = chatStore.exportConversation(conversationId);
      if (exported !== null) downloadText(exported.fileName, exported.markdown);
    },
  };
}

function previewOf(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90);
}

const noop = () => undefined;

const NEW_CONVERSATION: ChatConversation = { id: null, title: 'New conversation', messages: [] };

function useChat(chatParam: string): ChatData {
  const chat = useSyncExternalStore(chatStore.subscribeChat, chatStore.getChatState, chatStore.getChatState);
  return useMemo(() => {
    const stored = chatParam === NEW_CHAT ? undefined : chat.conversations.find((item) => item.id === chatParam);
    const items: ChatConversationSummary[] = chat.conversations.map((item) => {
      const last = item.messages[item.messages.length - 1];
      return { id: item.id, title: item.title, updatedAt: item.updatedAt, preview: last ? previewOf(last.markdown) : '' };
    });
    return {
      state: 'ready',
      conversation: stored ? { id: stored.id, title: stored.title, messages: stored.messages } : NEW_CONVERSATION,
      history: { state: 'ready', items, reload: noop, hasMore: false, moreState: 'idle', loadMore: noop },
      earlier: { has: false, state: 'idle', load: noop },
      providers: CHAT_PROVIDERS,
      selection: chat.selection,
      context: chat.context,
      failure: stored ? (chat.failures[stored.id] ?? null) : null,
      reload: noop,
    };
  }, [chat, chatParam]);
}

function useChatReopenId(): string {
  const read = () => {
    const current = chatStore.getChatState();
    return current.conversations.some((item) => item.id === current.lastOpened) ? current.lastOpened : NEW_CHAT;
  };
  return useSyncExternalStore(chatStore.subscribeChat, read, read);
}

function useChatContextOptions(query: string): ChatContextOptionsData {
  const state = useAppState();
  return useMemo(() => ({ items: chatStore.chatContextOptions(state, query), loading: false, error: false, retry: noop }), [state, query]);
}

function useChatActions(): ChatActions & ChatProposalActions {
  return useMemo(() => ({ ...buildChatActions(), ...buildChatProposalActions() }), []);
}

function useChatUsage(conversationId: string | null): ChatUsageData {
  const chat = useSyncExternalStore(chatStore.subscribeChat, chatStore.getChatState, chatStore.getChatState);
  return useMemo(() => ({ usage: conversationId === null ? null : chatStore.usageOf(conversationId), loading: false, error: false, load: noop }), [chat, conversationId]);
}

function buildChatProposalActions(): ChatProposalActions {
  const resultOf = (decided: chatStore.ProposalDecisionResult): ProposalResult => {
    if (decided === 'ok') return { ok: true };
    return { ok: false, reason: decided };
  };
  return {
    accept: (conversationId, messageId, proposalId, input) => Promise.resolve(resultOf(chatStore.acceptProposal(conversationId, messageId, proposalId, input))),
    discard: (conversationId, messageId, proposalId) => Promise.resolve(resultOf(chatStore.discardProposal(conversationId, messageId, proposalId))),
  };
}

export const chatHooks: Pick<DataHooks, 'useChat' | 'useChatReopenId' | 'useChatContextOptions' | 'useChatActions' | 'useChatUsage'> = {
  useChat,
  useChatReopenId,
  useChatContextOptions,
  useChatActions,
  useChatUsage,
};
