import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Label } from './label';
import { DatePicker, type DatePickerProps } from './date-picker';

function Live(props: DatePickerProps) {
  const [value, setValue] = useState(props.value);
  return <DatePicker {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Primitives/DatePicker',
  component: DatePicker,
  args: { value: '2026-10-30', today: '2026-10-27', label: 'Due date', onChange: () => undefined },
  render: (args) => (
    <div className="max-w-56">
      <Live {...args} />
    </div>
  ),
} satisfies Meta<typeof DatePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const NoDate: Story = { name: 'No date', args: { value: null } };

export const WithShortcuts: Story = { name: 'With shortcuts', args: { defaultOpen: true } };

export const Required: Story = { name: 'Required', args: { required: true, defaultOpen: true, label: 'Beginning' } };

export const InForm: Story = {
  name: 'In a form',
  render: (args) => (
    <div className="flex max-w-56 flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="period-from">From</Label>
        <Live {...args} id="period-from" label="From" value="2026-10-20" />
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="period-until">Until</Label>
        <Live {...args} id="period-until" label="Until" value="2026-10-12" aria-invalid aria-describedby="period-to-error" />
        <p id="period-to-error" className="text-xs text-destructive">
          The end date comes after the start date.
        </p>
      </div>
    </div>
  ),
};
