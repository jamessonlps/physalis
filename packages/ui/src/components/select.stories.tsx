import type { Meta, StoryObj } from '../storybook/csf';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from './select';

const meta = {
  title: 'Primitives/Select',
  component: Select,
  args: { defaultValue: 'manual' },
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

function SortOptions() {
  return (
    <SelectContent>
      <SelectGroup>
        <SelectLabel>Sort by</SelectLabel>
        <SelectItem value="manual">Manual</SelectItem>
        <SelectItem value="due date">Due date</SelectItem>
        <SelectItem value="priority">Priority</SelectItem>
      </SelectGroup>
      <SelectSeparator />
      <SelectItem value="title" disabled>
        Title (coming soon)
      </SelectItem>
    </SelectContent>
  );
}

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <Select {...args}>
      <SelectTrigger className="w-48" aria-label="Sorting">
        <SelectValue />
      </SelectTrigger>
      <SortOptions />
    </Select>
  ),
};

export const Placeholder: Story = {
  args: { defaultValue: undefined },
  render: (args) => (
    <Select {...args}>
      <SelectTrigger className="w-48" aria-label="Sorting">
        <SelectValue placeholder="Choose the sort order" />
      </SelectTrigger>
      <SortOptions />
    </Select>
  ),
};

export const Small: Story = {
  render: (args) => (
    <Select {...args}>
      <SelectTrigger size="sm" className="w-40" aria-label="Sorting">
        <SelectValue />
      </SelectTrigger>
      <SortOptions />
    </Select>
  ),
};

export const Invalid: Story = {
  render: (args) => (
    <Select {...args}>
      <SelectTrigger className="w-48" aria-invalid aria-label="Sorting">
        <SelectValue />
      </SelectTrigger>
      <SortOptions />
    </Select>
  ),
};

export const Disabled: Story = {
  args: { disabled: true },
  render: (args) => (
    <Select {...args}>
      <SelectTrigger className="w-48" aria-label="Sorting">
        <SelectValue />
      </SelectTrigger>
      <SortOptions />
    </Select>
  ),
};

export const Open: Story = {
  args: { defaultOpen: true },
  parameters: { layout: 'padded' },
  render: (args) => (
    <div className="h-64">
      <Select {...args}>
        <SelectTrigger className="w-48" aria-label="Sorting">
          <SelectValue />
        </SelectTrigger>
        <SortOptions />
      </Select>
    </div>
  ),
};
