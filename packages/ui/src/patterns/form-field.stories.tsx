import { Input } from '#components/input';
import { Textarea } from '#components/textarea';

import type { Meta, StoryObj } from '../storybook/csf';
import { FormField } from './form-field';

const meta = {
  title: 'Patterns/FormField',
  component: FormField,
  args: { label: 'Task title', children: <Input placeholder="What needs to be done?" /> },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FormField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithHelp: Story = {
  name: 'With help',
  args: {
    label: 'Estimate',
    help: 'Use hours and minutes, like 2h, 1h30, or 45m.',
    children: <Input defaultValue="1h30" />,
  },
};

export const WithError: Story = {
  name: 'With error',
  args: {
    label: 'Estimate',
    help: 'Use hours and minutes, like 2h, 1h30, or 45m.',
    error: 'I didn\'t understand "one hour". Write it as 1h or 60m.',
    children: <Input defaultValue="one hour" />,
  },
};

export const HiddenLabel: Story = {
  name: 'Hidden label',
  args: { label: 'Search tasks', hideLabel: true, children: <Input type="search" placeholder="Search tasks or refs" /> },
};

export const LongText: Story = {
  name: 'Long text',
  args: {
    label: 'Description',
    help: 'Markdown with lists, tables, and code.',
    children: <Textarea defaultValue={'Every relational update sends the **expected revision**.'} />,
  },
};
