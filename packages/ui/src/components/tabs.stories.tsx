import { KanbanIcon, ListIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

const meta = {
  title: 'Primitives/Tabs',
  component: Tabs,
  args: { defaultValue: 'write' },
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Segmented: Story = {
  render: (args) => (
    <Tabs {...args} className="max-w-md">
      <TabsList>
        <TabsTrigger value="write">Write</TabsTrigger>
        <TabsTrigger value="preview">Preview</TabsTrigger>
        <TabsTrigger value="history" disabled>
          History
        </TabsTrigger>
      </TabsList>
      <TabsContent value="write" className="text-sm text-muted-foreground">
        Markdown field.
      </TabsContent>
      <TabsContent value="preview" className="text-sm text-muted-foreground">
        Rendered preview.
      </TabsContent>
    </Tabs>
  ),
};

export const Underlined: Story = {
  args: { defaultValue: 'list' },
  render: (args) => (
    <Tabs {...args} className="max-w-md">
      <TabsList variant="line">
        <TabsTrigger value="list">
          <ListIcon />
          List
        </TabsTrigger>
        <TabsTrigger value="board">
          <KanbanIcon />
          Board
        </TabsTrigger>
      </TabsList>
      <TabsContent value="list" className="text-sm text-muted-foreground">
        Tasks grouped by status.
      </TabsContent>
      <TabsContent value="board" className="text-sm text-muted-foreground">
        Columns by status.
      </TabsContent>
    </Tabs>
  ),
};
