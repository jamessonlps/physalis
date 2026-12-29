import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Label } from './label';
import { Switch } from './switch';

const meta = {
  title: 'Primitives/Switch',
  component: Switch,
  args: { 'aria-label': 'Create tasks' },
} satisfies Meta<typeof Switch>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Off: Story = {};

export const On: Story = { args: { defaultChecked: true } };

export const Disabled: Story = { args: { disabled: true, defaultChecked: true } };

function WithLabelDemo() {
  const [checked, setChecked] = useState(true);
  return (
    <div className="flex max-w-sm items-start gap-3">
      <Switch id="assignee-column" checked={checked} onCheckedChange={setChecked} />
      <div className="flex flex-col gap-0.5">
        <Label htmlFor="assignee-column" className="text-sm text-foreground">
          Assignee column
        </Label>
        <p className="text-xs text-muted-foreground">Shows who is responsible for each task in the list.</p>
      </div>
    </div>
  );
}

export const WithLabel: Story = { name: 'With label', render: () => <WithLabelDemo /> };
