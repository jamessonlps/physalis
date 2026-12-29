import { KanbanIcon, ListIcon, PlusIcon } from 'lucide-react';

import { Button } from '#components/button';
import { NavTab, NavTabs } from '#components/nav-tabs';
import { WIDE_STORY } from '#fixtures/viewports';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Page } from './page';
import { PageHeader } from './page-header';
import { Toolbar, ToolbarSpacer } from './toolbar';

const meta = {
  title: 'Patterns/PageHeader',
  component: PageHeader,
  parameters: { layout: 'fullscreen' },
  args: { title: 'My work', meta: 'Tuesday, Oct 27, 2026' },
} satisfies Meta<typeof PageHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  args: { description: '2 overdue tasks and 3 due today, across all lists.' },
};

export const WithPathAndTabs: Story = {
  name: 'With path, tabs, and tools',
  args: {
    title: 'Backend',
    meta: '8 open tasks',
    breadcrumb: [{ label: 'Physalis' }, { label: 'v0.0' }],
    children: (
      <>
        <NavTabs aria-label="View">
          <NavTab to={{ kind: 'list', listId: 'l-backend' }} current icon={<ListIcon aria-hidden />}>
            List
          </NavTab>
          <NavTab to={{ kind: 'board', listId: 'l-backend' }} current={false} icon={<KanbanIcon aria-hidden />}>
            Board
          </NavTab>
        </NavTabs>
        <Toolbar>
          <Button variant="outline" size="sm">
            Filter
          </Button>
          <ToolbarSpacer />
          <Button size="sm">
            <PlusIcon />
            New task
          </Button>
        </Toolbar>
      </>
    ),
  },
};

export const WithActions: Story = {
  name: 'With actions',
  args: {
    title: 'Connections',
    meta: undefined,
    description: 'Who accesses Physalis through your agents and what each one can do.',
    actions: (
      <Button size="sm" onClick={logAction('onAuthorize')}>
        Create connection
      </Button>
    ),
  },
};

export const LongDescription: Story = {
  name: 'Description long',
  ...WIDE_STORY,
  render: (args) => (
    <Page
      width="content"
      header={
        <PageHeader
          {...args}
          title="Golden set"
          meta={undefined}
          description="Answers that a person rated as bad in the chat become case candidates for the reference set. Here you review each candidate, decide whether it goes into the set or is discarded, and check that the set still represents what Brain should answer well."
        />
      }
    >
      <p className="text-sm text-muted-foreground">The content paragraph also uses the container width, without a measure of its own.</p>
    </Page>
  ),
};

export const LongTitleOnMobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  name: 'Long title on mobile',
  args: {
    title: 'Office renovation and library move',
    meta: '14 open tasks',
    breadcrumb: [{ label: 'Personal' }, { label: 'Home' }],
  },
};
