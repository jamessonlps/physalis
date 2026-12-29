import { mentionOptions } from '#fixtures/references';
import { sampleRefOptions, you } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CommentComposer } from './comment-composer';

const meta = {
  title: 'Domain/CommentComposer',
  component: CommentComposer,
  args: {
    author: you,
    refs: sampleRefOptions,
    onSubmit: (markdown: string) => {
      logAction('onSubmit')(markdown);
      return true;
    },
  },
  decorators: [
    (Story) => (
      <div className="h-72 max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CommentComposer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithText: Story = {
  name: 'With text',
  args: { defaultValue: 'I reviewed the plan. **Still missing** coverage of the repeated `409` case, as in TASK-104.' },
};

export const RefSuggestions: Story = {
  name: 'Ref suggestions',
  args: { defaultValue: 'This depends on TASK-1' },
};

export const Uploading: Story = { args: { defaultValue: 'Pushing the fix now.', pending: true } };

export const Invalid: Story = {
  args: {
    defaultValue: 'Pushing the fix now.',
    error: 'The task moved lists while you were typing. Your text is still here; try again.',
  },
};

export const ServerSearch: Story = {
  name: 'Server search',
  args: { defaultValue: 'This depends on TASK-1', onQueryChange: logAction('onQueryChange') },
};

export const FailingSend: Story = {
  name: 'Failing send',
  args: {
    defaultValue: 'This text stays in the field, because the send returns a failure.',
    onSubmit: () => Promise.resolve(false),
    error: "The server didn't respond. Your text is still in the field; try again.",
  },
};

export const MentionWithAt: Story = {
  name: 'Mention with @',
  args: {
    defaultValue: 'Decided in @bus',
    mentions: { options: mentionOptions, onQueryChange: logAction('onQueryChange') },
    refTitles: { 'DOC-2': 'Hybrid search: decisions' },
  },
};
