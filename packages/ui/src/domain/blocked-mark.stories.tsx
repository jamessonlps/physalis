import type { Meta, StoryObj } from '../storybook/csf';
import { BlockedMark } from './blocked-mark';

const meta = {
  title: 'Domain/BlockedMark',
  component: BlockedMark,
  args: { count: 1 },
} satisfies Meta<typeof BlockedMark>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const MultipleTasks: Story = { name: 'Multiple tasks', args: { count: 3 } };

export const LockOnly: Story = { name: 'Lock icon only', args: { variant: 'icon', count: 2 } };

export const NotBlocked: Story = { name: "No lock (doesn't show)", args: { count: 0 } };
