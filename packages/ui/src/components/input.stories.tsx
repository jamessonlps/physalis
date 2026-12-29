import { SearchIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Input, PasswordInput } from './input';

const meta = {
  title: 'Primitives/Input',
  component: Input,
  args: { placeholder: 'Task title' },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Filled: Story = { args: { defaultValue: 'Revision conflict in update_task' } };

export const WithLabel: Story = {
  name: 'With label and help',
  render: (args) => (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="estimate" className="text-sm font-semibold">
        Estimate
      </label>
      <Input {...args} id="estimate" placeholder="2h, 1h30, or 45m" aria-describedby="estimate-help" />
      <p id="estimate-help" className="text-xs text-muted-foreground">
        Leave empty to remove.
      </p>
    </div>
  ),
};

export const WithIcon: Story = {
  name: 'With icon',
  render: (args) => (
    <div className="relative">
      <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
      <Input {...args} type="search" aria-label="Search" placeholder="Search tasks" className="pl-8" />
    </div>
  ),
};

export const Invalid: Story = {
  render: (args) => (
    <div className="flex flex-col gap-1.5">
      <Input {...args} aria-invalid defaultValue="two hours" aria-label="Estimate" />
      <p className="text-xs text-destructive">Use hours and minutes, like 2h or 45m.</p>
    </div>
  ),
};

export const Disabled: Story = { args: { disabled: true, defaultValue: 'Read-only' } };

export const Password: Story = {
  render: () => <PasswordInput aria-label="Password" defaultValue="blue-notebook-2026" autoComplete="current-password" />,
};
