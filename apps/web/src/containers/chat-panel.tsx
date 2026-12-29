import { m } from '@physalis/i18n';
import { CHAT_SUGGESTIONS, NEW_CHAT, toast, ChatScreen, type ChatSuggestion } from '@physalis/ui';
import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { chatHereOf } from '../api/mappers/chat-here';
import { questionBefore } from '../api/workflows/chat-save-title';
import { useChat, useChatActions, useChatContextOptions, useChatUsage, useClock } from '../data/hooks';
import { useChatDocActions, useChatDocEdits, useChatEdits, useChatStructureActions } from './use-chat-edits';
import { copy } from './chat-panel/copy';
import { useChatFollow } from './chat-panel/use-chat-follow';
import { useChatConversationActions } from './chat-panel/use-chat-conversation-actions';
import { useChatRating } from './chat-panel/use-chat-rating';
import { useChatNavigation } from './use-chat-navigation';
import { useChatProposals } from './use-chat-proposals';
import { useChatSave } from './use-chat-save';
import { useDocWrites } from './use-doc-navigation';
import { useTaskNavigation } from './use-task-navigation';

const SUGGESTIONS: ChatSuggestion[] = [...CHAT_SUGGESTIONS];

export function ChatPanelContainer({ chatParam }: { chatParam: string }) {
  const chat = useChat(chatParam);
  const { now } = useClock();
  const [contextQuery, setContextQuery] = useState('');
  const contextOptions = useChatContextOptions(contextQuery);
  const actions = useChatActions();
  const { openTask } = useTaskNavigation();
  const { openChat, closeChat } = useChatNavigation();
  const { openDoc } = useDocWrites();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { task: openRef } = useSearch({ from: '__root__' });
  const here = chatHereOf(pathname, openRef);
  const save = useChatSave();
  const conversationId = chat.conversation.id;
  const proposals = useChatProposals(conversationId, actions);
  const edits = useChatEdits(conversationId, actions);
  const docActions = useChatDocActions(conversationId, actions);
  const docEdits = useChatDocEdits(conversationId, actions);
  const structureActions = useChatStructureActions(conversationId, actions);
  const usage = useChatUsage(conversationId);
  const { follow, followAttach } = useChatFollow(chatParam, openChat);
  const conversationActions = useChatConversationActions(actions, conversationId, openChat);
  const rating = useChatRating(actions, conversationId);

  useEffect(() => {
    actions.rememberOpened(chatParam);
  }, [actions, chatParam]);

  const missing = chatParam !== NEW_CHAT && chat.state === 'ready' && conversationId === null;
  useEffect(() => {
    if (!missing) return;
    toast(m.chat.conversationGone);
    openChat(NEW_CHAT, true);
  }, [missing, openChat]);

  return (
    <>
      <ChatScreen
        state={chat.state}
        conversation={chat.conversation}
        conversations={chat.history.items}
        historyState={chat.history.state}
        onReloadHistory={chat.history.reload}
        hasMoreConversations={chat.history.hasMore}
        moreConversationsState={chat.history.moreState}
        onLoadMoreConversations={chat.history.loadMore}
        hasEarlier={chat.earlier.has}
        earlierState={chat.earlier.state}
        onLoadEarlier={chat.earlier.load}
        now={now}
        providers={chat.providers}
        selection={chat.selection}
        onSelectionChange={actions.select}
        context={chat.context}
        contextOptions={contextOptions.items}
        onContextQueryChange={setContextQuery}
        contextLoading={contextOptions.loading}
        contextError={contextOptions.error}
        onContextRetry={contextOptions.retry}
        onAddContext={actions.addContext}
        onRemoveContext={actions.removeContext}
        onAttachFiles={(files) => {
          void actions.attachFiles(conversationId, files).then(followAttach);
        }}
        suggestions={SUGGESTIONS}
        failure={chat.failure}
        autoFocus
        onSend={(text) => {
          void actions.send(conversationId, text, here).then(follow);
        }}
        onStop={() => {
          void actions.stop(conversationId ?? chatParam);
        }}
        onRetry={() => {
          void actions.retry(conversationId, follow, here);
        }}
        onReload={chat.reload}
        onOpenAiSettings={() => {
          void navigate({ to: '/settings/ai' });
        }}
        onNewConversation={conversationActions.onNewConversation}
        onOpenConversation={conversationActions.onOpenConversation}
        onRenameConversation={conversationActions.onRenameConversation}
        onDeleteConversation={conversationActions.onDeleteConversation}
        onOpenTask={openTask}
        onOpenCitation={(citation) => {
          if (citation.kind === 'task') openTask(citation.ref);
          else if (citation.kind === 'doc') openDoc(citation.ref);
        }}
        onCopyCode={(code) => {
          copy(code, m.chat.codeCopied);
        }}
        onCopyAnswer={(_message, text) => {
          copy(text, m.chat.answerCopied);
        }}
        onSaveAsDoc={(message) => {
          save.open('doc', message, questionBefore(chat.conversation.messages, message.id));
        }}
        onSaveAsTask={(message) => {
          save.open('task', message, questionBefore(chat.conversation.messages, message.id));
        }}
        onRateAnswer={rating.onRateAnswer}
        proposalListOptions={proposals.listOptions}
        decidingProposalId={proposals.deciding}
        proposalErrors={proposals.errors}
        onAcceptProposal={proposals.accept}
        onDiscardProposal={proposals.discard}
        undoingEditId={edits.undoing}
        editErrors={edits.errors}
        onUndoEdit={edits.undo}
        undoingDocActionId={docActions.undoing}
        docActionErrors={docActions.errors}
        onUndoDocAction={docActions.undo}
        undoingDocEditId={docEdits.undoing}
        docEditErrors={docEdits.errors}
        onUndoDocEdit={docEdits.undo}
        undoingStructureActionId={structureActions.undoing}
        structureActionErrors={structureActions.errors}
        onUndoStructureAction={structureActions.undo}
        onExportConversation={conversationActions.onExportConversation}
        usage={usage.usage}
        usageLoading={usage.loading}
        usageError={usage.error}
        onOpenUsage={usage.load}
        onClose={closeChat}
      />
      {save.dialog}
    </>
  );
}
