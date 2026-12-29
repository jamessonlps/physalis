import { MarkdownText } from './markdown';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AiSuggestion } from './ai-suggestion';

const description = `Today \`update_task\` overwrites the change of whoever wrote first.

- Compare the expected revision with the current revision before saving.
- Return the conflict with what changed and who changed it.
- Cover it with a test of two writes in a row.`;

const meta = {
  title: 'Domain/AiSuggestion',
  component: AiSuggestion,
  args: {
    state: 'ready',
    generatingLabel: 'is writing the description…',
    readyLabel: 'suggested this description',
    basis: ['the title', '2 subtasks'],
    acceptLabel: 'Use description',
    onAccept: logAction('onAccept'),
    onRegenerate: logAction('onRegenerate'),
    onDiscard: logAction('onDiscard'),
    onRetry: logAction('onRetry'),
    children: <MarkdownText>{description}</MarkdownText>,
  },
  decorators: [
    (Story) => (
      <div className="max-w-panel">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AiSuggestion>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Preview: Story = { name: 'Preview' };

export const Generating: Story = { args: { state: 'generating' } };

export const WithWarning: Story = {
  name: 'With a warning on accept',
  args: { acceptNote: 'Replaces the current description.' },
};

export const Invalid: Story = {
  args: { state: 'error', error: "Brain didn't respond. The description wasn't written and nothing was changed. Try again." },
};

export const SuggestedSubtasks: Story = {
  name: 'Subtask list',
  args: {
    generatingLabel: 'is thinking about subtasks…',
    readyLabel: 'suggested 3 subtasks',
    acceptLabel: 'Create 3 subtasks',
    basis: ['the title', 'description'],
    children: (
      <ul className="flex flex-col gap-1 text-base">
        <li>Record the expected revision on every write</li>
        <li>Return the conflict with who changed what</li>
        <li>Test two writes in a row</li>
      </ul>
    ),
  },
};
