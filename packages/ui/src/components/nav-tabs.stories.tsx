import { KanbanIcon, ListIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { NavTab, NavTabs } from './nav-tabs';

const meta = {
  title: 'Primitives/NavTabs',
  component: NavTabs,
} satisfies Meta<typeof NavTabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: () => (
    <NavTabs aria-label="View" className="max-w-xl">
      <NavTab to={{ kind: 'list', listId: 'l-backend' }} current icon={<ListIcon aria-hidden />}>
        List
      </NavTab>
      <NavTab to={{ kind: 'board', listId: 'l-backend' }} current={false} icon={<KanbanIcon aria-hidden />}>
        Board
      </NavTab>
    </NavTabs>
  ),
};
