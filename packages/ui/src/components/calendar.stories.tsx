import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Calendar, type CalendarProps } from './calendar';

function Live(props: CalendarProps) {
  const [value, setValue] = useState(props.value);
  return <Calendar {...props} value={value} onSelect={setValue} />;
}

const meta = {
  title: 'Primitives/Calendar',
  component: Calendar,
  args: { value: '2026-10-30', today: '2026-10-27', onSelect: () => undefined },
  render: (args) => (
    <div className="inline-flex rounded-lg border border-border bg-popover p-3 shadow-md">
      <Live {...args} />
    </div>
  ),
} satisfies Meta<typeof Calendar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const NoDate: Story = { name: 'No date', args: { value: null } };

export const OtherMonth: Story = { name: 'Another month', args: { value: '2027-01-05' } };
