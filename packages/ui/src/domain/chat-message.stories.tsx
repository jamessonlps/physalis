import {
  chatCitations,
  chatContextSelected,
  chatProposalListOptions,
  chatTaskEditUndone,
  editAnswer,
  citedAnswer,
  docEditAnswer,
  failedAnswer,
  failedEmptyAnswer,
  proposalAnswer,
  structureActionAnswer,
  stoppedAnswer,
  streamingAnswer,
  tasksAnswer,
  userMessage,
} from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatMessage } from './chat-message';

const meta = {
  title: 'Domain/ChatMessage',
  component: ChatMessage,
  args: {
    message: tasksAnswer,
    onOpenTask: logAction('onOpenTask'),
    onOpenCitation: logAction('onOpenCitation'),
    onCopyCode: logAction('onCopyCode'),
    onCopy: logAction('onCopy'),
    onSaveAsDoc: logAction('onSaveAsDoc'),
    onSaveAsTask: logAction('onSaveAsTask'),
    onRate: logAction('onRate'),
    onFollowUp: logAction('onFollowUp'),
    proposalListOptions: chatProposalListOptions,
    onAcceptProposal: logAction('onAcceptProposal'),
    onDiscardProposal: logAction('onDiscardProposal'),
    onUndoEdit: logAction('onUndoEdit'),
    onUndoDocEdit: logAction('onUndoDocEdit'),
    onUndoStructureAction: logAction('onUndoStructureAction'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-96 max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatMessage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Question: Story = { args: { message: userMessage } };

export const QuestionWithContext: Story = {
  name: 'Question with context',
  args: {
    message: {
      ...userMessage,
      markdown: 'Summarize what TASK-135 asks for, using the MCP contract.',
      context: chatContextSelected,
    },
  },
};

export const AnswerWithTasks: Story = { name: 'Answer with tasks', args: { showFollowUps: true } };

export const AnswerWithCitations: Story = { name: 'Answer with citations', args: { message: citedAnswer, showFollowUps: true } };

export const AnswerWithProposal: Story = { name: 'Answer with a task proposal', args: { message: proposalAnswer } };

export const Replying: Story = { args: { message: streamingAnswer } };

export const OnlyLookingUp: Story = {
  name: 'Only looking up',
  args: {
    message: {
      ...streamingAnswer,
      markdown: '',
      toolCalls: [{ id: 'x', kind: 'search', label: 'Searched tasks for "due this week"', status: 'running' }],
    },
  },
};

export const Interrupted: Story = { args: { message: stoppedAnswer } };

export const AnswerFailed: Story = { name: 'Answer that failed', args: { message: failedAnswer, showFollowUps: true } };

export const AnswerFailedNoText: Story = { name: 'Answer that failed with no text', args: { message: failedEmptyAnswer } };

export const Rated: Story = {
  args: { message: { ...tasksAnswer, feedback: { rating: 'down', reason: 'not-found' } } },
};

export const RatingReason: Story = {
  name: 'Reason for the rating',
  args: { message: tasksAnswer, defaultFeedbackOpen: true },
};

export const NoActions: Story = {
  name: 'Without actions',
  render: (args) => <ChatMessage message={args.message} />,
};

export const OneCitation: Story = {
  name: 'With one citation',
  args: {
    message: {
      ...citedAnswer,
      markdown: 'Search fuses the two layers [1].',
      citations: chatCitations.slice(0, 1),
      unsupportedClaims: 0,
    },
  },
  render: (args) => <ChatMessage message={args.message} />,
};

export const WithEdit: Story = { name: 'With an edit', args: { message: editAnswer } };

export const WithUndoneEdit: Story = {
  name: 'With an undone edit',
  args: { message: { ...editAnswer, edits: [chatTaskEditUndone] } },
};

export const WithDocEdit: Story = { name: 'With a doc edit', args: { message: docEditAnswer } };

export const WithStructureAction: Story = { name: 'With a structure action', args: { message: structureActionAnswer } };
