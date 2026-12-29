import { useState } from 'react';

import { StatusBadge } from '#domain/status-badge';
import { TaskRow, TaskRowHeader } from '#domain/task-row';
import { TODAY, sampleTasks, statusDoing, statuses } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CollapsibleGroup } from './collapsible-group';

const meta = {
  title: 'Patterns/CollapsibleGroup',
  component: CollapsibleGroup,
  args: { title: 'Physalis', count: 2, heading: 3, open: true, onOpenChange: logAction('onOpenChange'), children: null },
  decorators: [
    (Story) => (
      <div className="@container max-w-5xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CollapsibleGroup>;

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

function Tree({ initiallyOpen }: { initiallyOpen: boolean }) {
  const [space, setSpace] = useState(initiallyOpen);
  const [list, setList] = useState(initiallyOpen);
  const [status, setStatus] = useState(initiallyOpen);
  return (
    <CollapsibleGroup title="Physalis" count={2} heading={3} open={space} onOpenChange={setSpace}>
      <CollapsibleGroup title="v0.0 › Backend" count={2} heading={4} level={1} open={list} onOpenChange={setList}>
        <CollapsibleGroup
          title={<StatusBadge status={statusDoing} />}
          count={2}
          level={2}
          open={status}
          onOpenChange={setStatus}
        >
          {rows}
        </CollapsibleGroup>
      </CollapsibleGroup>
    </CollapsibleGroup>
  );
}

export const Default: Story = { name: 'Default', args: { children: rows } };

export const Collapsed: Story = { args: { open: false, children: rows } };

export const StatusLevel: Story = {
  name: 'Status level (no section title)',
  args: { title: <StatusBadge status={statusDoing} />, heading: undefined, level: 2, children: rows },
};

export const OpenTree: Story = {
  name: 'Three-level tree',
  render: () => <Tree initiallyOpen />,
};

export const CollapsedTree: Story = {
  name: 'Collapsed tree',
  render: () => <Tree initiallyOpen={false} />,
};
