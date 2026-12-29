import { useState } from 'react';

import type { CategoryColor } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CategoryColorPicker } from './category-color-picker';

function Live({ initial }: { initial: CategoryColor }) {
  const [color, setColor] = useState<CategoryColor>(initial);
  return (
    <CategoryColorPicker
      value={color}
      onChange={(next) => {
        setColor(next);
        logAction('onChange')(next);
      }}
    />
  );
}

const meta = {
  title: 'Domain/CategoryColorPicker',
  component: CategoryColorPicker,
  args: { value: 'blue', onChange: logAction('onChange') },
  render: (args) => <Live initial={args.value} />,
} satisfies Meta<typeof CategoryColorPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Yellow: Story = { args: { value: 'yellow' } };

export const Disabled: Story = { args: { disabled: true } };
