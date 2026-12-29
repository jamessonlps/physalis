import { ListIcon, MoonIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from './command';
import { Kbd, KbdGroup } from './kbd';

const meta = {
  title: 'Primitives/Command',
  component: Command,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Command>;

export default meta;
type Story = StoryObj<typeof meta>;

function Items() {
  return (
    <>
      <CommandInput placeholder="Search lists or actions" />
      <CommandList>
        <CommandEmpty>Nothing found.</CommandEmpty>
        <CommandGroup heading="Lists">
          <CommandItem>
            <ListIcon />
            Backend
            <CommandShortcut>Physalis › v0.0</CommandShortcut>
          </CommandItem>
          <CommandItem>
            <ListIcon />
            Interface
            <CommandShortcut>Physalis › v0.0</CommandShortcut>
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Actions">
          <CommandItem>
            <PlusIcon />
            Create task
          </CommandItem>
          <CommandItem>
            <SearchIcon />
            Open search
            <CommandShortcut>
              <Kbd>/</Kbd>
            </CommandShortcut>
          </CommandItem>
          <CommandItem>
            <MoonIcon />
            Toggle theme
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </>
  );
}

export const Default: Story = {
  name: 'Default',
  render: () => (
    <Command className="max-w-md border border-border shadow-md">
      <Items />
    </Command>
  ),
};

function DialogDemo() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
        }}
      >
        Open commands
        <KbdGroup>
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
      </Button>
      <CommandDialog open={open} onOpenChange={setOpen} title="Commands" description="Search for a list or an action.">
        <Items />
      </CommandDialog>
    </>
  );
}

export const InDialog: Story = { name: 'In a dialog', render: () => <DialogDemo /> };
