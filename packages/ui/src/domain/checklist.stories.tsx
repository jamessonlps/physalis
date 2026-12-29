import { useState } from 'react';

import { sampleChecklists } from '#fixtures/tasks';
import type { TaskChecklist as ChecklistData } from '#lib/domain';
import { applyChecklistEdit } from '#lib/checklist';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Checklist, type ChecklistProps } from './checklist';

function Live(props: ChecklistProps) {
  const [checklist, setChecklist] = useState<ChecklistData | null>(props.checklist);
  const [counter, setCounter] = useState(0);
  if (checklist === null) return <p className="text-sm text-muted-foreground">Checklist deleted.</p>;
  return (
    <Checklist
      checklist={checklist}
      {...(props.onEdit
        ? {
            onEdit: (edit) => {
              props.onEdit?.(edit);
              setCounter(counter + 1);
              setChecklist(applyChecklistEdit(checklist, edit, () => `new-${String(counter)}`));
            },
          }
        : {})}
    />
  );
}

const meta = {
  title: 'Domain/Checklist',
  component: Checklist,
  args: { checklist: sampleChecklists[0] ?? { id: 'c', title: 'Checklist', items: [] }, onEdit: logAction('onEdit') },
  render: (args) => <Live {...args} />,
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Checklist>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Finished: Story = {
  name: 'Completed',
  args: {
    checklist: {
      id: 'c-ok',
      title: 'Before publishing',
      items: [
        { id: 'o1', text: 'Run the test suite', done: true },
        { id: 'o2', text: 'Update the changelog', done: true },
      ],
    },
  },
};

export const Empty: Story = { args: { checklist: { id: 'c-empty', title: 'Test plan', items: [] } } };

export const LongItem: Story = {
  name: 'Long item',
  args: {
    checklist: {
      id: 'c-long',
      title: 'Review',
      items: [
        {
          id: 'l1',
          text: 'Check that the conflict message says who changed, what and when, and that it offers both ways out to the agent and to the person',
          done: false,
        },
        { id: 'l2', text: 'Short', done: true },
      ],
    },
  },
};

export const ReadOnly: Story = {
  name: 'Read-only',
  render: (args) => <Checklist checklist={args.checklist} />,
};
