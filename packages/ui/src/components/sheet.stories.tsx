import { MenuIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from './sheet';

const meta = {
  title: 'Primitives/Sheet',
  component: Sheet,
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

function Navigation({ side }: { side: 'left' | 'right' }) {
  return (
    <SheetContent side={side}>
      <SheetHeader>
        <SheetTitle>Physalis</SheetTitle>
        <SheetDescription>Spaces, folders, and lists.</SheetDescription>
      </SheetHeader>
      <ul className="flex flex-col gap-1 px-4 text-sm">
        <li>My work</li>
        <li>Search</li>
        <li>Backend</li>
        <li>Interface</li>
      </ul>
      <SheetFooter>
        <Button variant="outline">Close</Button>
      </SheetFooter>
    </SheetContent>
  );
}

export const Left: Story = {
  render: (args) => (
    <Sheet {...args}>
      <SheetTrigger asChild>
        <Button variant="outline" size="icon" aria-label="Open navigation">
          <MenuIcon />
        </Button>
      </SheetTrigger>
      <Navigation side="left" />
    </Sheet>
  ),
};

export const RightOpen: Story = {
  name: 'Right, open',
  args: { defaultOpen: true },
  render: (args) => (
    <Sheet {...args}>
      <SheetTrigger asChild>
        <Button variant="outline">Open</Button>
      </SheetTrigger>
      <Navigation side="right" />
    </Sheet>
  ),
};
