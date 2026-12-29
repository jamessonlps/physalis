import { StatusBadge } from '#domain/status-badge';
import { TaskRow, TaskRowHeader } from '#domain/task-row';
import { TODAY, overdueWork, sampleTasks, statusDoing, statuses } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Section } from './section';

const meta = {
  title: 'Patterns/Section',
  component: Section,
  args: { title: 'For today', count: 2, children: null },
  decorators: [
    (Story) => (
      <div className="@container max-w-5xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

const rows = (
  <div className="border-t border-border">
    <TaskRowHeader />
    {sampleTasks.slice(0, 2).map((task) => (
      <TaskRow key={task.id} task={task} statuses={statuses} today={TODAY} onOpen={logAction('onOpen')} />
    ))}
  </div>
);

export const Default: Story = { name: 'Default', args: { hint: 'Due today, by priority', children: rows } };

export const Attention: Story = {
  name: 'Warning',
  args: {
    title: 'Overdue',
    count: overdueWork.length,
    tone: 'danger',
    hint: 'Due date before today, still open',
    children: rows,
  },
};

export const Collapsible: Story = {
  name: 'Collapsible (status group)',
  args: { title: <StatusBadge status={statusDoing} />, count: 2, collapsible: true, children: rows },
};

export const Collapsed: Story = {
  args: {
    title: <StatusBadge status={statusDoing} />,
    count: 2,
    collapsible: true,
    defaultOpen: false,
    children: rows,
  },
};
