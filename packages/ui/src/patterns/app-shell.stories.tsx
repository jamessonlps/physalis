import { useState } from 'react';

import { Button } from '#components/button';
import { AppSidebar } from '#domain/app-sidebar';
import { AppTopBar } from '#domain/app-top-bar';
import { EmptyState } from '#domain/empty-state';
import { TaskRow, TaskRowHeader } from '#domain/task-row';
import { TODAY, sampleFavorites, sampleSpaces, statuses, todayWork, you } from '#fixtures/tasks';
import { WIDE_STORY } from '#fixtures/viewports';
import { sampleSpacesWithDocs } from '#fixtures/workspace';
import { TRASH_DESCRIPTION, TRASH_EMPTY_DESCRIPTION, TRASH_EMPTY_TITLE } from '#lib/trash';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SampleChat } from '../storybook/sample-chat';
import { AppShell } from './app-shell';
import { Page } from './page';
import { PageHeader } from './page-header';
import { Section } from './section';

const meta = {
  title: 'Patterns/AppShell',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function SampleContent() {
  return (
    <Page header={<PageHeader title="My work" meta="Tuesday, Oct 27, 2026" />}>
      <Section title="For today" count={todayWork.length}>
        <div className="border-t border-border">
          <TaskRowHeader />
          {todayWork.map((item) => (
            <TaskRow
              key={item.task.id}
              task={item.task}
              statuses={statuses}
              today={TODAY}
              location={item.location}
              onOpen={logAction('onOpen')}
            />
          ))}
        </div>
      </Section>
    </Page>
  );
}

function SamplePanel() {
  return (
    <EmptyState
      kind="empty"
      title="Side panel"
      description="The open task screen goes here. Below 1280 px, the panel covers the main area."
      action={
        <Button variant="outline" onClick={logAction('onClose')}>
          Close panel
        </Button>
      }
    />
  );
}

export const Default: Story = {
  name: 'Default',
  render: () => (
    <AppFrame section="my-work" banner>
      <SampleContent />
    </AppFrame>
  ),
};

export const WithBackupWarning: Story = {
  name: 'With backup notice',
  render: () => (
    <AppFrame section="my-work" banner backupBanner={{ level: 'warning', reasons: ['backup_overdue', 'destination_not_validated'] }}>
      <SampleContent />
    </AppFrame>
  ),
};

export const WithPanel: Story = {
  name: 'With panel',
  render: () => (
    <AppFrame section="my-work" panel={<SamplePanel />}>
      <SampleContent />
    </AppFrame>
  ),
};

export const WithChatOpen: Story = {
  name: 'With chat open',
  render: () => (
    <AppFrame section="my-work" chat={<SampleChat />}>
      <SampleContent />
    </AppFrame>
  ),
};

export const WithChatAndTask: Story = {
  name: 'With chat and task open',
  render: () => (
    <AppFrame section="my-work" chat={<SampleChat />} panel={<SamplePanel />}>
      <SampleContent />
    </AppFrame>
  ),
};

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  render: () => (
    <AppFrame section="my-work" banner>
      <SampleContent />
    </AppFrame>
  ),
};

export const DrawerOpen: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  name: 'Mobile with drawer open',
  render: () => (
    <AppFrame section="list" activeListId="l-backend" defaultNavigationOpen>
      <SampleContent />
    </AppFrame>
  ),
};

export const DrawerWithSignOut: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  name: 'Mobile with drawer and sign out',
  render: () => (
    <AppFrame section="list" activeListId="l-backend" defaultNavigationOpen signOut>
      <SampleContent />
    </AppFrame>
  ),
};

export const WithContextMenu: Story = {
  name: 'With context menu',
  render: () => (
    <AppFrame section="list" activeListId="l-backend" editing menuFor="f-v00">
      <SampleContent />
    </AppFrame>
  ),
};

export const WithFavorites: Story = {
  name: 'With favorites',
  render: () => (
    <AppFrame section="list" activeListId="l-backend" favorites={sampleFavorites}>
      <SampleContent />
    </AppFrame>
  ),
};

export const ComDocs: Story = {
  name: 'Com docs',
  render: () => (
    <AppFrame
      section="doc"
      activeDocId="doc-search"
      activeListId="l-backend"
      editing
      menuFor="f-v00"
      library={{ docCount: 6, imports: true }}
      spaces={sampleSpacesWithDocs}
    >
      <SampleContent />
    </AppFrame>
  ),
};

function CollapsibleShell({ section }: { section: 'list' | 'my-work' }) {
  const [collapsed, setCollapsed] = useState(true);
  return (
    <AppShell
      sidebarCollapsed={collapsed}
      onSidebarCollapsedChange={setCollapsed}
      sidebar={
        <AppSidebar
          section={section}
          activeListId={section === 'list' ? 'l-backend' : null}
          spaces={sampleSpaces}
          myWorkCount={6}
          user={you}
          organization={{ pendingApprovals: 2 }}
          archived
          trash
          library={{ docCount: 6, imports: true }}
          onSignOut={logAction('onSignOut')}
        />
      }
      topBar={<AppTopBar onSearch={logAction('onSearch')} notifications={{ unread: 3 }} chat={{ open: false, onToggle: logAction('onToggleChat') }} />}
    >
      <SampleContent />
    </AppShell>
  );
}

export const CollapsedMenu: Story = {
  name: 'Collapsed menu',
  render: () => <CollapsibleShell section="list" />,
};

export const CollapsedMenuOnWide: Story = {
  name: 'Collapsed menu on a wide screen',
  ...WIDE_STORY,
  render: () => <CollapsibleShell section="my-work" />,
};

export const WithTrash: Story = {
  name: 'With Trash',
  render: () => (
    <AppShell
      sidebar={
        <AppSidebar
          section="trash"
          spaces={sampleSpaces}
          myWorkCount={6}
          user={you}
          organization={{ pendingApprovals: 3 }}
          archived
          trash
        />
      }
      topBar={<AppTopBar onSearch={logAction('onSearch')} notifications={{ unread: 3 }} chat={{ open: false, onToggle: logAction('onToggleChat') }} />}
    >
      <Page header={<PageHeader title="Trash" description={TRASH_DESCRIPTION} />}>
        <EmptyState kind="done" title={TRASH_EMPTY_TITLE} description={TRASH_EMPTY_DESCRIPTION} />
      </Page>
    </AppShell>
  ),
};
