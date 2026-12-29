import { TimerIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import { Input } from './input';
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from './popover';

const meta = {
  title: 'Primitives/Popover',
  component: Popover,
} satisfies Meta<typeof Popover>;

export default meta;
type Story = StoryObj<typeof meta>;

function Content() {
  return (
    <PopoverContent align="start">
      <PopoverHeader>
        <PopoverTitle>Estimate</PopoverTitle>
        <PopoverDescription>Hours and minutes, like 2h or 45m.</PopoverDescription>
      </PopoverHeader>
      <Input aria-label="Estimate" defaultValue="1h30" />
      <div className="mt-3 flex justify-end gap-1.5">
        <Button size="sm" variant="ghost">
          Clear
        </Button>
        <Button size="sm">Save</Button>
      </div>
    </PopoverContent>
  );
}

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <Popover {...args}>
      <PopoverTrigger asChild>
        <Button variant="outline">
          <TimerIcon />
          1 h 30
        </Button>
      </PopoverTrigger>
      <Content />
    </Popover>
  ),
};

export const Open: Story = {
  args: { defaultOpen: true },
  render: (args) => (
    <div className="h-56">
      <Popover {...args}>
        <PopoverTrigger asChild>
          <Button variant="outline">
            <TimerIcon />
            1 h 30
          </Button>
        </PopoverTrigger>
        <Content />
      </Popover>
    </div>
  ),
};

export const Disabled: Story = {
  render: (args) => (
    <Popover {...args}>
      <PopoverTrigger asChild>
        <Button variant="outline" disabled>
          <TimerIcon />
          No estimate
        </Button>
      </PopoverTrigger>
      <Content />
    </Popover>
  ),
};
