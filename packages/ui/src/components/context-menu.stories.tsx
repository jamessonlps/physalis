import { FolderPlusIcon, ListPlusIcon, PencilIcon } from 'lucide-react';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from './context-menu';

const meta = {
  title: 'Primitives/ContextMenu',
  component: ContextMenu,
} satisfies Meta<typeof ContextMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: () => (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="flex h-32 max-w-sm items-center justify-center rounded-lg border border-dashed border-input text-sm text-muted-foreground">
          Right-click here
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuLabel>Physalis</ContextMenuLabel>
        <ContextMenuItem onSelect={logAction('new folder')}>
          <FolderPlusIcon />
          New folder
        </ContextMenuItem>
        <ContextMenuItem onSelect={logAction('new list')}>
          <ListPlusIcon />
          New list
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={logAction('rename')}>
          <PencilIcon />
          Rename space
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  ),
};
