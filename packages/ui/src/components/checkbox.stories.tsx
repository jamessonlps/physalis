import type { Meta, StoryObj } from '../storybook/csf';
import { Checkbox } from './checkbox';

const meta = {
  title: 'Primitives/Checkbox',
  component: Checkbox,
  args: { 'aria-label': 'Show closed' },
} satisfies Meta<typeof Checkbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Checked: Story = { args: { defaultChecked: true } };

export const Indeterminate: Story = { args: { checked: 'indeterminate' } };

export const WithLabel: Story = {
  name: 'With label',
  render: (args) => (
    <div className="flex flex-col gap-2.5">
      {['Urgent', 'High', 'Normal', 'No priority'].map((label, index) => (
        <label key={label} className="flex items-center gap-2 text-sm">
          <Checkbox {...args} aria-label={undefined} defaultChecked={index < 2} />
          {label}
        </label>
      ))}
    </div>
  ),
};

export const Invalid: Story = { args: { 'aria-invalid': true } };

export const Disabled: Story = { args: { disabled: true, defaultChecked: true } };
