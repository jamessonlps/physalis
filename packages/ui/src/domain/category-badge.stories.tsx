import { CATEGORY_COLOR_LABEL, CATEGORY_COLORS } from '#lib/domain';

import type { Meta, StoryObj } from '../storybook/csf';
import { CategoryBadge, CategoryDot } from './category-badge';

const meta = {
  title: 'Domain/CategoryBadge',
  component: CategoryBadge,
  args: { color: 'blue', children: 'Backend' },
} satisfies Meta<typeof CategoryBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Palette: Story = {
  name: 'Categorical palette',
  render: () => (
    <div className="flex flex-wrap gap-2">
      {CATEGORY_COLORS.map((color) => (
        <CategoryBadge key={color} color={color}>
          {CATEGORY_COLOR_LABEL[color]}
        </CategoryBadge>
      ))}
    </div>
  ),
};

export const DropdownOptions: Story = {
  name: 'Dropdown options',
  render: () => (
    <ul className="flex w-56 flex-col rounded-lg border border-border bg-popover p-1 shadow-md">
      {CATEGORY_COLORS.map((color) => (
        <li key={color} className="flex h-8 items-center gap-2 rounded-sm px-2 text-sm">
          <CategoryDot color={color} />
          {CATEGORY_COLOR_LABEL[color]}
        </li>
      ))}
    </ul>
  ),
};
