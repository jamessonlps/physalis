import type { Meta, StoryObj } from '../storybook/csf';
import { Checkbox } from './checkbox';
import { Input } from './input';
import { Label } from './label';

const meta = {
  title: 'Primitives/Label',
  component: Label,
} satisfies Meta<typeof Label>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: () => (
    <div className="flex max-w-xs flex-col gap-1">
      <Label htmlFor="label-title">Task title</Label>
      <Input id="label-title" placeholder="What needs to be done?" />
    </div>
  ),
};

export const ComCheckbox: Story = {
  name: 'Com checkbox',
  render: () => (
    <div className="flex items-center gap-2">
      <Checkbox id="label-closed" defaultChecked />
      <Label htmlFor="label-closed" className="text-sm font-normal text-foreground">
        Show closed
      </Label>
    </div>
  ),
};
