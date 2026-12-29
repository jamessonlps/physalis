import { BotIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Badge } from './badge';

const meta = {
  title: 'Primitives/Badge',
  component: Badge,
  args: { children: 'v0.0' },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Variants: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-center gap-2">
      <Badge {...args}>Default</Badge>
      <Badge {...args} variant="secondary">
        Secondary
      </Badge>
      <Badge {...args} variant="outline">
        Outline
      </Badge>
      <Badge {...args} variant="success">
        Undone
      </Badge>
      <Badge {...args} variant="warning">
        80% of the quota
      </Badge>
      <Badge {...args} variant="destructive">
        Conflict
      </Badge>
      <Badge {...args} variant="agent">
        <BotIcon />
        Agent
      </Badge>
    </div>
  ),
};
