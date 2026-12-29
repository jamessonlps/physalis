import { backendStatusItems, toStatus } from '#fixtures/statuses';
import { TODAY, sampleTasks, statusDoing, statusDone, statusTodo } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { BoardCard } from './board-card';
import { BoardColumn } from './board-column';

const meta = {
  title: 'Domain/BoardColumn',
  component: BoardColumn,
  args: { status: statusDoing, count: 2, onAddTask: logAction('onAddTask') },
  decorators: [
    (Story) => (
      <div className="flex h-128 gap-3">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BoardColumn>;

export default meta;
type Story = StoryObj<typeof meta>;

const doing = sampleTasks.filter((task) => task.status.group === 'active');

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <BoardColumn {...args} count={doing.length}>
      {doing.map((task) => (
        <BoardCard key={task.id} task={task} today={TODAY} onOpen={logAction('onOpen')} />
      ))}
    </BoardColumn>
  ),
};

export const Empty: Story = { args: { status: statusDone, count: 0 } };

export const DropTarget: Story = {
  name: 'Drag target',
  args: { status: statusTodo, count: 0, isDragging: true, isDropTarget: true },
};

export const Loading: Story = { args: { count: 0, loading: true } };

const doingItem = backendStatusItems[1] ?? { id: 's-doing', name: 'In progress', color: 'orange', group: 'active', taskCount: 2, archivedCount: 0 };

export const WithColor: Story = {
  name: 'With color',
  args: { status: toStatus(doingItem) },
  render: (args) => (
    <BoardColumn {...args} count={doing.length}>
      {doing.map((task) => (
        <BoardCard key={task.id} task={task} today={TODAY} onOpen={logAction('onOpen')} />
      ))}
    </BoardColumn>
  ),
};

export const WithEditMenu: Story = {
  name: 'With edit menu',
  args: {
    status: toStatus(doingItem),
    editing: {
      item: doingItem,
      statuses: backendStatusItems,
      canMoveLeft: false,
      canMoveRight: true,
      onUpdate: logAction('onUpdate'),
      onMove: logAction('onMove'),
      onDelete: logAction('onDelete'),
    },
  },
};
