import { useState } from 'react';

import { NOW, TODAY, claudeCode, people, sampleTask, sampleTasks, statuses } from '#fixtures/tasks';
import type { TaskSummary } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TaskRow, TaskRowHeader, TaskRowSkeleton } from './task-row';

const meta = {
  title: 'Domain/TaskRow',
  component: TaskRow,
  args: {
    task: sampleTask,
    statuses,
    today: TODAY,
    onOpen: logAction('onOpen'),
    onChange: logAction('onChange'),
  },
  decorators: [
    (Story) => (
      <div className="@container max-w-5xl border-t border-border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TaskRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Selected: Story = { args: { selected: true } };

export const ReadOnly: Story = {
  name: 'Read-only',
  render: (args) => <TaskRow task={args.task} statuses={args.statuses} today={args.today} onOpen={args.onOpen} />,
};

export const ComLocal: Story = {
  name: 'With location (My work)',
  args: { location: 'Physalis › v0.0 › Backend' },
};

function EditableListDemo() {
  const [tasks, setTasks] = useState<TaskSummary[]>(sampleTasks);
  return (
    <>
      <TaskRowHeader />
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          statuses={statuses}
          today={TODAY}
          onOpen={logAction('onOpen')}
          onChange={(patch) => {
            setTasks((current) =>
              current.map((item) => {
                if (item.id !== task.id) return item;
                const status = statuses.find((option) => option.id === patch.statusId) ?? item.status;
                return {
                  ...item,
                  ...(patch.title === undefined ? {} : { title: patch.title }),
                  ...(patch.priority === undefined ? {} : { priority: patch.priority }),
                  ...(patch.type === undefined ? {} : { type: patch.type }),
                  ...(patch.dueDate === undefined ? {} : { dueDate: patch.dueDate }),
                  ...(patch.estimateMinutes === undefined ? {} : { estimateMinutes: patch.estimateMinutes }),
                  status,
                  updatedAt: NOW,
                };
              }),
            );
          }}
        />
      ))}
    </>
  );
}

export const EditableList: Story = {
  name: 'List with inline editing',
  render: () => <EditableListDemo />,
};

export const Loading: Story = {
  render: () => (
    <>
      <TaskRowHeader />
      <TaskRowSkeleton />
      <TaskRowSkeleton />
      <TaskRowSkeleton />
    </>
  ),
};

export const WithAssignee: Story = {
  name: 'With assignee',
  render: (args) => (
    <>
      <TaskRowHeader showAssignee />
      <TaskRow {...args} task={{ ...sampleTask, assignee: claudeCode }} showAssignee assignees={people} />
      <TaskRow {...args} task={{ ...sampleTasks[1] ?? sampleTask, assignee: null }} showAssignee assignees={people} />
    </>
  ),
};

export const WithOpenMenu: Story = {
  name: 'With open menu',
  args: { onDelete: logAction('onDelete'), defaultMenuOpen: true },
  render: (args) => (
    <>
      <TaskRowHeader actions />
      <TaskRow {...args} />
    </>
  ),
};
