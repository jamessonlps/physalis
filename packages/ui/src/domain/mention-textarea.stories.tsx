import { useState } from 'react';

import { mentionOptions } from '#fixtures/references';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MentionTextarea, type MentionTextareaProps } from './mention-textarea';

function Field(args: MentionTextareaProps) {
  const [value, setValue] = useState(args.value);
  return (
    <MentionTextarea
      {...args}
      value={value}
      onValueChange={(next) => {
        setValue(next);
        args.onValueChange(next);
      }}
    />
  );
}

const search = {
  options: mentionOptions,
  onQueryChange: logAction('onQueryChange'),
};

const meta = {
  title: 'Domain/MentionTextarea',
  component: MentionTextarea,
  parameters: { layout: 'padded' },
  args: {
    value: '',
    onValueChange: logAction('onValueChange'),
    'aria-label': 'Description in Markdown',
    className: 'min-h-32',
    mentions: search,
    onChoose: logAction('onChoose'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-96 max-w-xl">
        <Story />
      </div>
    ),
  ],
  render: (args) => <Field {...args} />,
} satisfies Meta<typeof MentionTextarea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default', args: { value: 'See the plan in ' } };

export const WithResults: Story = { name: 'With results', args: { value: 'See the plan in @bus', defaultCaret: 20 } };

export const NoResults: Story = {
  name: 'No results',
  args: { value: 'See the plan in @zzz', defaultCaret: 20, mentions: { ...search, options: [] } },
};

export const Searching: Story = {
  name: 'Searching',
  args: { value: 'See the plan in @bus', defaultCaret: 20, mentions: { ...search, options: [], loading: true } },
};

export const SearchFailed: Story = {
  name: 'Search error',
  args: { value: 'See the plan in @bus', defaultCaret: 20, mentions: { ...search, options: [], error: true, onRetry: logAction('onRetry') } },
};

export const NoMention: Story = { name: 'No mention', args: { value: 'Type @here', defaultCaret: 13, mentions: undefined } };
