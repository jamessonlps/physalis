import { useState } from 'react';

import { claudeCode, people, you } from '#fixtures/tasks';
import type { Actor } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AssigneePicker } from './assignee-picker';

const meta = {
  title: 'Domain/AssigneePicker',
  component: AssigneePicker,
  args: { value: claudeCode, people, onChange: logAction('onChange') },
} satisfies Meta<typeof AssigneePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

function Live({ initial, defaultOpen = false }: { initial: Actor | null; defaultOpen?: boolean }) {
  const [value, setValue] = useState<Actor | null>(initial);
  return (
    <AssigneePicker
      value={value}
      people={people}
      defaultOpen={defaultOpen}
      onChange={(id) => {
        setValue(people.find((actor) => actor.id === id) ?? null);
      }}
    />
  );
}

export const Default: Story = { name: 'Default', render: () => <Live initial={claudeCode} /> };

export const You: Story = { name: 'You', render: () => <Live initial={you} /> };

export const NoAssignee: Story = { name: 'No assignee', render: () => <Live initial={null} /> };

export const Open: Story = { render: () => <Live initial={claudeCode} defaultOpen /> };
