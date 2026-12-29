import { statusDoing, statusDone, statusReview, statusTodo, statuses } from '#fixtures/tasks';
import { CATEGORY_COLORS, CATEGORY_COLOR_LABEL, STATUS_GROUPS, STATUS_GROUP_LABEL } from '#lib/domain';

import type { Meta, StoryObj } from '../storybook/csf';
import { StatusBadge, StatusGlyph } from './status-badge';

const meta = {
  title: 'Domain/StatusBadge',
  component: StatusBadge,
  args: { status: statusDoing },
} satisfies Meta<typeof StatusBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const ThreeGroups: Story = {
  name: 'Three groups',
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {statuses.map((status) => (
          <StatusBadge key={status.id} status={status} />
        ))}
      </div>
      <div className="flex flex-wrap gap-4">
        {statuses.map((status) => (
          <StatusBadge key={status.id} status={status} variant="inline" />
        ))}
      </div>
      <div className="flex gap-3">
        <StatusGlyph group="not-started" />
        <StatusGlyph group="active" />
        <StatusGlyph group="closed" />
      </div>
    </div>
  ),
};

export const IconOnly: Story = { name: 'Icon only', args: { status: statusReview, iconOnly: true } };

export const NotStarted: Story = { name: 'Not started', args: { status: statusTodo } };

export const Closed: Story = { args: { status: statusDone } };

export const Colors: Story = {
  render: () => (
    <div className="flex flex-col gap-5">
      {STATUS_GROUPS.map((group) => (
        <div key={group} className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-muted-foreground">{STATUS_GROUP_LABEL[group]}</p>
          <div className="flex flex-wrap gap-2">
            {CATEGORY_COLORS.map((color) => (
              <StatusBadge key={color} status={{ id: `${group}-${color}`, name: CATEGORY_COLOR_LABEL[color], group, color }} />
            ))}
          </div>
          <div className="flex flex-wrap gap-4">
            {CATEGORY_COLORS.map((color) => (
              <StatusBadge key={color} variant="inline" status={{ id: `${group}-${color}`, name: CATEGORY_COLOR_LABEL[color], group, color }} />
            ))}
          </div>
        </div>
      ))}
    </div>
  ),
};
