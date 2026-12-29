import type { Meta, StoryObj } from '../storybook/csf';
import { Skeleton } from './skeleton';

const meta = {
  title: 'Primitives/Skeleton',
  component: Skeleton,
} satisfies Meta<typeof Skeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default', args: { className: 'h-4 w-48' } };

export const Rows: Story = {
  render: () => (
    <div className="flex max-w-xl flex-col">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="flex h-row items-center gap-3 border-b border-border">
          <Skeleton className="size-4" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-14" />
        </div>
      ))}
    </div>
  ),
};
