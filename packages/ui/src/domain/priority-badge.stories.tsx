import { PRIORITIES } from '#lib/domain';

import type { Meta, StoryObj } from '../storybook/csf';
import { PriorityBadge } from './priority-badge';

const meta = {
  title: 'Domain/PriorityBadge',
  component: PriorityBadge,
  args: { priority: 'high' },
} satisfies Meta<typeof PriorityBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const All: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-5">
        {PRIORITIES.map((priority) => (
          <PriorityBadge key={priority} priority={priority} />
        ))}
      </div>
      <div className="flex gap-3">
        {PRIORITIES.map((priority) => (
          <PriorityBadge key={priority} priority={priority} iconOnly />
        ))}
      </div>
    </div>
  ),
};

export const NoPriority: Story = { name: 'No priority', args: { priority: 'none' } };
