import { LinkIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import { Kbd } from './kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

const meta = {
  title: 'Primitives/Tooltip',
  component: Tooltip,
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <Tooltip {...args}>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Copy link">
          <LinkIcon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Copy link</TooltipContent>
    </Tooltip>
  ),
};

export const WithShortcut: Story = {
  name: 'With shortcut',
  args: { defaultOpen: true },
  render: (args) => (
    <div className="pt-10">
      <Tooltip {...args}>
        <TooltipTrigger asChild>
          <Button variant="outline">Close panel</Button>
        </TooltipTrigger>
        <TooltipContent>
          Close <Kbd>Esc</Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  ),
};

export const OnDisabledButton: Story = {
  name: 'On a disabled button',
  args: { defaultOpen: true },
  render: (args) => (
    <div className="pt-10">
      <Tooltip {...args}>
        <TooltipTrigger asChild>
          <span tabIndex={0} className="inline-flex rounded-md">
            <Button disabled>Reorder</Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>Reordering only works with manual sorting</TooltipContent>
      </Tooltip>
    </div>
  ),
};
