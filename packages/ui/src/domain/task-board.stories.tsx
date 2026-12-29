import { useState } from 'react';

import type { TaskGroup, TaskMove } from '#lib/domain';
import { TODAY, sampleGroups } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TaskBoard } from './task-board';

function applyMove(groups: TaskGroup[], move: TaskMove): TaskGroup[] {
  const task = groups.flatMap((group) => group.tasks).find((item) => item.id === move.taskId);
  if (!task) return groups;
  return groups.map((group) => {
    const rest = group.tasks.filter((item) => item.id !== move.taskId);
    if (group.status.id !== move.toStatusId) return { ...group, tasks: rest };
    const moved = { ...task, status: group.status };
    const at = move.beforeId ? rest.findIndex((item) => item.id === move.beforeId) + 1 : 0;
    return { ...group, tasks: [...rest.slice(0, at), moved, ...rest.slice(at)] };
  });
}

function Interactive({ reorderable }: { reorderable: boolean }) {
  const [groups, setGroups] = useState(sampleGroups);
  return (
    <TaskBoard
      groups={groups}
      reorderable={reorderable}
      today={TODAY}
      onOpenTask={logAction('onOpenTask')}
      onMoveTask={(move) => {
        logAction('onMoveTask')(move);
        setGroups((current) => applyMove(current, move));
      }}
      onCreateTask={logAction('onCreateTask')}
    />
  );
}

const meta = {
  title: 'Domain/TaskBoard',
  component: TaskBoard,
  parameters: { layout: 'fullscreen' },
  args: {
    groups: sampleGroups,
    reorderable: true,
    today: TODAY,
    onOpenTask: logAction('onOpenTask'),
    onMoveTask: logAction('onMoveTask'),
  },
  decorators: [
    (Story) => (
      <div className="flex h-screen flex-col">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TaskBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default (manual sorting)', render: () => <Interactive reorderable /> };

export const StatusChangeOnly: Story = {
  name: 'Sorted by deadline (dragging only changes the status)',
  render: () => <Interactive reorderable={false} />,
};

export const Loading: Story = {
  args: { loading: true, groups: sampleGroups.map((group) => ({ status: group.status, tasks: [] })) },
};
