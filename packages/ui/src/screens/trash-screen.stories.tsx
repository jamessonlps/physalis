import type { ReactNode } from 'react';

import { AppSidebar } from '#domain/app-sidebar';
import { AppTopBar } from '#domain/app-top-bar';
import { trashItems, trashItemsWithDocs } from '#fixtures/organize';
import { sampleSpaces, you } from '#fixtures/tasks';
import { AppShell } from '#patterns/app-shell';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TrashScreen } from './trash-screen';

function TrashFrame({ children }: { children: ReactNode }) {
  return (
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
      {children}
    </AppShell>
  );
}

const meta = {
  title: 'Screens/Trash',
  component: TrashScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    items: trashItems,
    onRestore: logAction('onRestore'),
    onPurge: logAction('onPurge'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <TrashFrame>
        <Story />
      </TrashFrame>
    ),
  ],
} satisfies Meta<typeof TrashScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithTasks: Story = { name: 'With tasks' };

export const ComDocs: Story = { name: 'Com docs', args: { items: trashItemsWithDocs } };

export const RestoringDoc: Story = { name: 'Restoring doc', args: { items: trashItemsWithDocs, pending: { 'DOC-31': 'restore' } } };

export const Empty: Story = { args: { items: [] } };

export const Loading: Story = { args: { state: 'loading', items: [] } };

export const LoadFailed: Story = { name: 'Error loading', args: { state: 'error', items: [] } };

export const Restoring: Story = { args: { pending: { 't-131': 'restore' } } };

export const DeletingForGood: Story = { name: 'Deleting permanently', args: { pending: { 't-124': 'purge' } } };

export const WithError: Story = {
  name: 'With error',
  args: {
    errors: {
      't-099': 'The source list no longer exists. Recreate the list or move the task before restoring.',
      't-087': "Couldn't restore the task. Try again.",
    },
  },
};

export const OnMobile: Story = { name: 'On mobile', globals: MOBILE_GLOBALS, tags: ['mobile'] };
