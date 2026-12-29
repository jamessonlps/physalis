import { useState } from 'react';

import {
  chatContextOptions,
  chatContextSelected,
  chatContextUploading,
  chatHistory,
  chatNow,
  chatProposalListOptions,
  chatProviders,
  chatSelection,
  chatSuggestions,
  chatUsage,
  chatUsageTwoProviders,
  conversationCited,
  conversationEdit,
  conversationDocAction,
  conversationDocActionUndone,
  conversationDocEdit,
  conversationDocEditUndone,
  conversationStructureAction,
  conversationStructureActionUndone,
  conversationFailed,
  conversationProposal,
  conversationSimple,
  conversationStopped,
  conversationStreaming,
  conversationTasks,
  conversationUnanswered,
  conversationWithContext,
  emptyConversation,
} from '#fixtures/chat';
import {
  contextKey,
  type ChatContextItem,
  type ChatConversation,
  type ChatConversationSummary,
  type ChatSelection,
} from '#lib/chat';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SamplePage } from '../storybook/sample-page';
import { ChatScreen, type ChatScreenProps } from './chat-screen';

function Live(props: ChatScreenProps) {
  const [context, setContext] = useState<ChatContextItem[]>(props.context);
  const [selection, setSelection] = useState<ChatSelection>(props.selection);
  const [history, setHistory] = useState<ChatConversationSummary[]>(props.conversations);
  const [conversation, setConversation] = useState<ChatConversation>(props.conversation);
  return (
    <ChatScreen
      {...props}
      context={context}
      selection={selection}
      conversations={history}
      conversation={conversation}
      onAddContext={(item) => {
        setContext((current) => [...current, item]);
        props.onAddContext(item);
      }}
      onRemoveContext={(item) => {
        setContext((current) => current.filter((entry) => contextKey(entry) !== contextKey(item)));
        props.onRemoveContext(item);
      }}
      onSelectionChange={(next) => {
        setSelection(next);
        props.onSelectionChange(next);
      }}
      onRenameConversation={(id, title) => {
        setHistory((current) => current.map((item) => (item.id === id ? { ...item, title } : item)));
        props.onRenameConversation(id, title);
      }}
      onDeleteConversation={(id) => {
        setHistory((current) => current.filter((item) => item.id !== id));
        props.onDeleteConversation(id);
      }}
      onSend={(text) => {
        setConversation((current) => ({
          ...current,
          messages: [
            ...current.messages,
            { id: `m-new-${String(current.messages.length)}`, role: 'user', markdown: text, createdAt: chatNow },
          ],
        }));
        props.onSend(text);
      }}
    />
  );
}

const meta = {
  title: 'Screens/Chat',
  component: ChatScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    conversation: conversationSimple,
    conversations: chatHistory,
    now: chatNow,
    providers: chatProviders,
    selection: chatSelection,
    onSelectionChange: logAction('onSelectionChange'),
    context: [],
    contextOptions: chatContextOptions,
    onAddContext: logAction('onAddContext'),
    onRemoveContext: logAction('onRemoveContext'),
    onAttachFiles: logAction('onAttachFiles'),
    suggestions: chatSuggestions,
    onSend: logAction('onSend'),
    onStop: logAction('onStop'),
    onRetry: logAction('onRetry'),
    onReload: logAction('onReload'),
    onReloadHistory: logAction('onReloadHistory'),
    onOpenAiSettings: logAction('onOpenAiSettings'),
    onNewConversation: logAction('onNewConversation'),
    onOpenConversation: logAction('onOpenConversation'),
    onRenameConversation: logAction('onRenameConversation'),
    onDeleteConversation: logAction('onDeleteConversation'),
    onOpenTask: logAction('onOpenTask'),
    onOpenCitation: logAction('onOpenCitation'),
    onCopyCode: logAction('onCopyCode'),
    onCopyAnswer: logAction('onCopyAnswer'),
    onSaveAsDoc: logAction('onSaveAsDoc'),
    onSaveAsTask: logAction('onSaveAsTask'),
    onRateAnswer: logAction('onRateAnswer'),
    proposalListOptions: chatProposalListOptions,
    onAcceptProposal: logAction('onAcceptProposal'),
    onDiscardProposal: logAction('onDiscardProposal'),
    onUndoEdit: logAction('onUndoEdit'),
    onUndoDocAction: logAction('onUndoDocAction'),
    onUndoDocEdit: logAction('onUndoDocEdit'),
    onUndoStructureAction: logAction('onUndoStructureAction'),
    onClose: logAction('onClose'),
  },
  render: (args) => <Live {...args} />,
  decorators: [
    (Story) => (
      <AppFrame section="my-work" chat={<Story />}>
        <SamplePage />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ChatScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Start: Story = { name: 'Beginning', args: { conversation: emptyConversation } };

export const Conversation: Story = {};

export const Replying: Story = { args: { conversation: conversationStreaming } };

export const WithCitations: Story = { name: 'With citations', args: { conversation: conversationCited } };

export const WithTasksInAnswer: Story = {
  name: 'With tasks in the answer',
  args: { conversation: conversationTasks },
};

export const WithTaskProposal: Story = {
  name: 'With proposed tasks',
  args: { conversation: conversationProposal },
};

export const WithEdit: Story = {
  name: 'With an edit',
  args: { conversation: conversationEdit },
};

export const DocAction: Story = {
  name: 'Doc action',
  args: { conversation: conversationDocAction },
};

export const DocActionUndone: Story = {
  name: 'Doc action undone',
  args: { conversation: conversationDocActionUndone },
};

export const DocEdit: Story = {
  name: 'Edit of doc',
  args: { conversation: conversationDocEdit },
};

export const DocEditUndone: Story = {
  name: 'Edit of doc undone',
  args: { conversation: conversationDocEditUndone },
};

export const StructureAction: Story = {
  name: 'Structure action',
  args: { conversation: conversationStructureAction },
};

export const StructureActionUndone: Story = {
  name: 'Structure action undone',
  args: { conversation: conversationStructureActionUndone },
};

export const WithConversationUsage: Story = {
  name: 'With conversation usage',
  args: { usage: chatUsage, onOpenUsage: logAction('onOpenUsage'), defaultUsageOpen: true },
};

export const UsageWithTwoProviders: Story = {
  name: 'Usage with two providers',
  args: { usage: chatUsageTwoProviders, onOpenUsage: logAction('onOpenUsage'), defaultUsageOpen: true },
};

export const UsageOnMobile: Story = {
  name: 'Usage on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { usage: chatUsageTwoProviders, onOpenUsage: logAction('onOpenUsage'), defaultUsageOpen: true },
};

export const ExportMenu: Story = {
  name: 'Menu with export',
  args: { defaultView: 'history', defaultMenuFor: 'c-search', onExportConversation: logAction('onExportConversation') },
};

export const WithContext: Story = {
  name: 'With context',
  args: { conversation: conversationWithContext, context: chatContextSelected },
};

export const ProviderFailed: Story = {
  name: 'Provider error',
  args: {
    conversation: conversationFailed,
    selection: { providerId: 'google', modelId: 'gemini-4-neon' },
    failure: { kind: 'retry', reason: 'provider' },
  },
};

export const LimitReached: Story = {
  name: 'Limit reached',
  args: {
    conversation: conversationTasks,
    selection: { providerId: 'openai', modelId: 'gpt-6.2-sol' },
    failure: { kind: 'limit', providerId: 'openai', limit: 'US$ 5,00', resetsAt: '2026-10-28T00:00:00-03:00' },
  },
};

export const LimitWithOtherModel: Story = {
  name: 'Limit, with another model chosen',
  args: {
    conversation: conversationUnanswered,
    failure: { kind: 'limit', providerId: 'openai', limit: 'US$ 5,00', resetsAt: '2026-10-28T00:00:00-03:00' },
  },
};

export const AnswerInterrupted: Story = { name: 'Answer interrupted', args: { conversation: conversationStopped } };

export const AnswerFailed: Story = {
  name: 'Answer that failed',
  args: { conversation: conversationFailed, failure: { kind: 'retry', reason: 'interrupted' } },
};

export const AiNeedsAdjustment: Story = {
  name: 'AI needs setup',
  args: { conversation: conversationUnanswered, failure: { kind: 'setup' } },
};

export const ContextNeedsOtherModel: Story = {
  name: 'Context that asks for another model',
  args: { conversation: conversationWithContext, context: chatContextSelected, failure: { kind: 'policy' } },
};

export const QuestionWithoutAnswer: Story = {
  name: 'Question without answer',
  args: { conversation: conversationUnanswered, failure: { kind: 'retry', reason: 'network' } },
};

export const FileUploading: Story = {
  name: 'File uploading',
  args: { conversation: conversationSimple, context: chatContextUploading },
};

export const Log: Story = { name: 'History', args: { defaultView: 'history' } };

export const LogLoading: Story = {
  name: 'History loading',
  args: { defaultView: 'history', historyState: 'loading', conversations: [] },
};

export const LogWithError: Story = {
  name: 'History with error',
  args: { defaultView: 'history', historyState: 'error', conversations: [] },
};

export const LogEmpty: Story = {
  name: 'History empty',
  args: { defaultView: 'history', conversations: [], conversation: emptyConversation },
};

export const NegativeRating: Story = {
  name: 'Bad rating',
  args: { conversation: conversationTasks, defaultFeedbackOpen: true },
};

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { conversation: conversationCited },
};

export const MobileStart: Story = {
  name: 'Mobile, start',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { conversation: emptyConversation },
};

export const Loading: Story = { args: { state: 'loading' } };

export const Invalid: Story = { args: { state: 'error' } };

export const Empty: Story = {
  name: 'Empty',
  args: { providers: [], conversation: emptyConversation },
};

export const WithEarlierMessages: Story = {
  name: 'With earlier messages',
  args: { conversation: conversationCited, hasEarlier: true, earlierState: 'idle', onLoadEarlier: logAction('onLoadEarlier') },
};

export const LoadingEarlierMessages: Story = {
  name: 'Loading earlier messages',
  args: { conversation: conversationCited, hasEarlier: true, earlierState: 'loading', onLoadEarlier: logAction('onLoadEarlier') },
};

export const LogWithMorePages: Story = {
  name: 'History with more pages',
  args: { defaultView: 'history', hasMoreConversations: true, moreConversationsState: 'idle', onLoadMoreConversations: logAction('onLoadMoreConversations') },
};
