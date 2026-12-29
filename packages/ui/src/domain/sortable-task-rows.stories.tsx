import { useEffect, useState } from 'react';

import { TODAY, people, sampleGroups, statuses } from '#fixtures/tasks';
import type { TaskSummary } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SortableTaskRows } from './sortable-task-rows';
import { TaskRowHeader } from './task-row';

const todo = sampleGroups[0]?.tasks ?? [];

const meta = {
  title: 'Domain/SortableTaskRows',
  component: SortableTaskRows,
  args: {
    tasks: todo,
    reorderable: true,
    groupName: 'To do',
    statuses,
    today: TODAY,
    openTaskRef: null,
    onOpen: logAction('onOpen'),
    onChange: logAction('onChange'),
    onReorder: logAction('onReorder'),
    assignees: people,
  },
  decorators: [
    (Story) => (
      <div className="@container max-w-5xl border-t border-border pl-6">
        <TaskRowHeader />
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SortableTaskRows>;

export default meta;
type Story = StoryObj<typeof meta>;

function Live({ focusHandle }: { focusHandle: boolean }) {
  const [tasks, setTasks] = useState<TaskSummary[]>(todo);
  useEffect(() => {
    if (focusHandle) document.querySelector<HTMLElement>('[data-slot="drag-handle"]')?.focus();
  }, [focusHandle]);
  return (
    <SortableTaskRows
      tasks={tasks}
      reorderable
      groupName="To do"
      statuses={statuses}
      today={TODAY}
      openTaskRef={null}
      onOpen={logAction('onOpen')}
      onChange={logAction('onChange')}
      onReorder={(move) => {
        setTasks((current) => {
          const moving = current.find((item) => item.id === move.taskId);
          if (!moving) return current;
          const rest = current.filter((item) => item.id !== move.taskId);
          const index = move.beforeId === null ? 0 : rest.findIndex((item) => item.id === move.beforeId) + 1;
          return [...rest.slice(0, index), moving, ...rest.slice(index)];
        });
      }}
    />
  );
}

export const Default: Story = { name: 'Default', render: () => <Live focusHandle={false} /> };

export const HandleFocused: Story = { name: 'Handle with focus', render: () => <Live focusHandle /> };

export const NoReorder: Story = { name: 'Without reordering', args: { reorderable: false } };
