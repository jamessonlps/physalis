import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Label } from './label';
import { NumberInput, type NumberInputProps } from './number-input';

function Live(props: NumberInputProps) {
  const [value, setValue] = useState(props.value);
  return <NumberInput {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Primitives/NumberInput',
  component: NumberInput,
  args: { value: 40, min: 0, max: 500, 'aria-label': 'Task quota', onChange: () => undefined },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof NumberInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithUnit: Story = { name: 'With unit', args: { suffix: 'tasks', className: 'w-40' } };

export const Thousands: Story = { args: { value: 1284, max: 10_000 } };

export const Disabled: Story = { args: { disabled: true } };

export const InForm: Story = {
  name: 'In a form, with error',
  render: (args) => (
    <div className="max-w-xs">
      <div className="flex flex-col gap-1">
        <Label htmlFor="task-quota">Task quota</Label>
        <Live {...args} id="task-quota" value={null} aria-invalid aria-describedby="task-quota-error" />
        <p id="task-quota-error" className="text-xs text-destructive">
          Use a number from 1 to 500.
        </p>
      </div>
    </div>
  ),
};
