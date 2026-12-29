import { ListFilterIcon, PlusIcon } from 'lucide-react';

import { Button } from '#components/button';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import type { Meta, StoryObj } from '../storybook/csf';
import { Toolbar, ToolbarNote, ToolbarSpacer } from './toolbar';

const meta = {
  title: 'Patterns/Toolbar',
  component: Toolbar,
} satisfies Meta<typeof Toolbar>;

export default meta;
type Story = StoryObj<typeof meta>;

function Controls({ note = false }: { note?: boolean }) {
  return (
    <Toolbar>
      <Button variant="outline" size="sm">
        <ListFilterIcon />
        Filter
      </Button>
      <Button variant="outline" size="sm">
        Sort: Due date
      </Button>
      {note ? <ToolbarNote>Sorted by due date: dragging only changes the status</ToolbarNote> : null}
      <ToolbarSpacer />
      <Button size="sm">
        <PlusIcon />
        New task
      </Button>
    </Toolbar>
  );
}

export const Default: Story = { name: 'Default', render: () => <Controls /> };

export const WithWarning: Story = { name: 'With warning', render: () => <Controls note /> };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], render: () => <Controls note /> };
