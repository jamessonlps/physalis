import type { Meta, StoryObj } from '../storybook/csf';
import { Separator } from './separator';

const meta = {
  title: 'Primitives/Separator',
  component: Separator,
} satisfies Meta<typeof Separator>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Horizontal: Story = {
  render: (args) => (
    <div className="max-w-sm text-sm">
      <p className="font-semibold">Description</p>
      <Separator {...args} className="my-3" />
      <p className="text-muted-foreground">Subtasks</p>
    </div>
  ),
};

export const Vertical: Story = {
  render: (args) => (
    <div className="flex h-6 items-center gap-3 text-sm">
      <span>List</span>
      <Separator {...args} orientation="vertical" />
      <span>Board</span>
    </div>
  ),
};
