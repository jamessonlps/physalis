import { useState } from 'react';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ReorderableOptions } from './reorderable-options';

const OPTIONS = [
  { id: 'priority', label: 'Priority' },
  { id: 'due date', label: 'Due date' },
  { id: 'estimate', label: 'Estimate' },
  { id: 'type', label: 'Type' },
  { id: 'tags', label: 'Tags' },
];

function Interactive({ initial }: { initial: string[] }) {
  const [value, setValue] = useState(initial);
  return (
    <div className="w-72 rounded-lg border border-border bg-popover p-3">
      <ReorderableOptions
        noun="column"
        options={OPTIONS}
        value={value}
        onChange={(next) => {
          setValue(next);
          logAction('onChange')(next);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/ReorderableOptions',
  component: ReorderableOptions,
  args: { options: OPTIONS, value: ['priority', 'due date', 'type'], noun: 'column', onChange: logAction('onChange') },
  render: (args) => <Interactive initial={args.value} />,
} satisfies Meta<typeof ReorderableOptions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const AllVisible: Story = { name: 'All visible', args: { value: OPTIONS.map((option) => option.id) } };

export const NoneVisible: Story = { name: 'None visible', args: { value: [] } };
