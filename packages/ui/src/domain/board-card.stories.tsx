import { TODAY, sampleTask, sampleTasks, you } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { BoardCard, BoardCardSkeleton } from './board-card';

const meta = {
  title: 'Domain/BoardCard',
  component: BoardCard,
  args: { task: sampleTask, today: TODAY, onOpen: logAction('onOpen') },
  decorators: [
    (Story) => (
      <div className="w-board-column rounded-lg bg-muted p-2">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BoardCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Selected: Story = { args: { selected: true } };

export const Dragging: Story = {
  name: 'Dragging',
  render: (args) => (
    <div className="flex flex-col gap-2">
      <BoardCard {...args} state="placeholder" />
      <BoardCard {...args} state="overlay" />
    </div>
  ),
};

export const Variety: Story = {
  render: (args) => (
    <div className="flex flex-col gap-2">
      {sampleTasks.map((task) => (
        <BoardCard key={task.id} {...args} task={task} />
      ))}
    </div>
  ),
};

export const Loading: Story = { render: () => <BoardCardSkeleton /> };

export const WithAssignee: Story = { name: 'With assignee', args: { task: { ...sampleTask, assignee: you } } };

export const WithOpenMenu: Story = {
  name: 'With open menu',
  args: { onDelete: logAction('onDelete'), defaultMenuOpen: true },
};

export const WithDeleteMenu: Story = { name: 'With Delete menu', args: { onDelete: logAction('onDelete') } };
