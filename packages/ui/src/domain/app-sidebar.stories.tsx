import { sampleSpaces, sampleSpacesWithSubfolders, you } from '#fixtures/tasks';
import { sampleSpacesWithDocs } from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AppSidebar } from './app-sidebar';

const meta = {
  title: 'Domain/AppSidebar',
  component: AppSidebar,
  parameters: { layout: 'fullscreen' },
  args: { section: 'list', activeListId: 'l-backend', spaces: sampleSpaces, myWorkCount: 6, user: you },
  decorators: [
    (Story) => (
      <div className="h-screen w-sidebar border-r border-border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppSidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const MyWork: Story = { name: 'In My work', args: { section: 'my-work', activeListId: null } };

export const Loading: Story = { args: { spacesState: 'loading', myWorkCount: null } };

export const Invalid: Story = { args: { spacesState: 'error', onRetrySpaces: logAction('onRetrySpaces') } };

export const WithSignOut: Story = { name: 'With sign out', args: { onSignOut: logAction('onSignOut') } };

export const NoRename: Story = {
  name: 'Without rename',
  args: { editing: { onCreate: logAction('onCreate') }, defaultMenuFor: 'f-v00' },
};

export const WithDocsAndImports: Story = {
  name: 'Docs and imports',
  args: { section: 'docs', activeListId: null, spaces: sampleSpacesWithDocs, library: { docCount: 6, imports: true } },
};

export const DocsWithoutImports: Story = {
  name: 'Docs without imports',
  args: { section: 'docs', activeListId: null, spaces: sampleSpacesWithDocs, library: { docCount: 6, imports: false } },
};

export const ArchivedOnly: Story = {
  name: 'Archived only',
  args: { section: 'archived', activeListId: null, archived: true },
};

export const ApprovalsAndArchived: Story = {
  name: 'Approvals and Archived',
  args: { section: 'approvals', activeListId: null, organization: { pendingApprovals: 3 }, archived: true },
};

export const WithTrash: Story = {
  name: 'With Trash',
  args: { section: 'trash', activeListId: null, organization: { pendingApprovals: 3 }, archived: true, trash: true },
};

export const WithSubfolders: Story = {
  name: 'With subfolders',
  args: { spaces: sampleSpacesWithSubfolders, activeListId: 'l-renewals' },
};
