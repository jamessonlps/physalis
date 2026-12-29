import type { Meta, StoryObj } from '../storybook/csf';
import { ScrollArea } from './scroll-area';

const meta = {
  title: 'Primitives/ScrollArea',
  component: ScrollArea,
} satisfies Meta<typeof ScrollArea>;

export default meta;
type Story = StoryObj<typeof meta>;

const refs = Array.from({ length: 30 }, (_, index) => `TASK-${String(101 + index)}`);

export const Vertical: Story = {
  render: (args) => (
    <ScrollArea {...args} className="h-64 w-64 rounded-lg border border-border">
      <ul className="p-3 text-sm">
        {refs.map((ref) => (
          <li key={ref} className="border-b border-border py-1.5 font-mono text-xs last:border-0">
            {ref}
          </li>
        ))}
      </ul>
    </ScrollArea>
  ),
};

export const Horizontal: Story = {
  render: (args) => (
    <ScrollArea {...args} className="w-96 rounded-lg border border-border">
      <div className="flex w-max gap-3 p-3">
        {['To do', 'In progress', 'In review', 'Blocked', 'Done'].map((name) => (
          <div key={name} className="flex h-24 w-40 items-start rounded-md bg-muted p-2 text-sm font-semibold">
            {name}
          </div>
        ))}
      </div>
    </ScrollArea>
  ),
};
