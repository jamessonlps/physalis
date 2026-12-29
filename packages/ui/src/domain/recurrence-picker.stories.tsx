import { useState } from 'react';

import type { Recurrence } from '#lib/domain';
import { TODAY } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { RecurrencePicker, type RecurrencePickerProps } from './recurrence-picker';

function Live(props: RecurrencePickerProps) {
  const [value, setValue] = useState<Recurrence | null>(props.value);
  return (
    <div className="flex h-96 items-start">
      <RecurrencePicker
        {...props}
        value={value}
        onChange={(next) => {
          setValue(next);
          props.onChange(next);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/RecurrencePicker',
  component: RecurrencePicker,
  args: { value: null, dueDate: '2026-10-27', today: TODAY, onChange: logAction('onChange') },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof RecurrencePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const NoRepeat: Story = { name: 'No repeat, open', args: { defaultOpen: true } };

export const Weekly: Story = {
  name: 'Weekly',
  args: { value: { rule: { kind: 'weekly', weekdays: [1, 3, 5] }, from: 'due' }, defaultOpen: true },
};

export const Monthly: Story = {
  name: 'Monthly',
  args: { value: { rule: { kind: 'monthly' }, from: 'due' }, dueDate: '2026-10-31', defaultOpen: true },
};

export const EveryNDays: Story = {
  name: 'Every N days, from closing',
  args: { value: { rule: { kind: 'every-n-days', interval: 10 }, from: 'closed' }, defaultOpen: true },
};

export const NoDueDate: Story = {
  name: 'No due date',
  args: { value: { rule: { kind: 'daily' }, from: 'due' }, dueDate: null, defaultOpen: true },
};
