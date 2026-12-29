import { sampleSpaces, sampleSpacesWithSubfolders } from '#fixtures/tasks';
import { sampleLocalOnlySpaceIds, sampleSpacesWithDocs, sampleSpacesWithLocalOnly } from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SidebarTree } from './sidebar-tree';

const meta = {
  title: 'Domain/SidebarTree',
  component: SidebarTree,
  args: {
    spaces: sampleSpaces,
    activeListId: 'l-backend',
  },
  decorators: [
    (Story) => (
      <div className="w-sidebar bg-sidebar py-3">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SidebarTree>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const NoSelection: Story = { name: 'No list active', args: { activeListId: null } };

export const Empty: Story = { args: { spaces: [] } };

export const Loading: Story = { args: { state: 'loading' } };

export const Invalid: Story = { args: { state: 'error', onRetry: logAction('onRetry') } };

export const MenuDoDoc: Story = {
  name: 'Menu do doc',
  args: {
    spaces: sampleSpacesWithDocs,
    activeDocId: 'doc-search',
    activeListId: null,
    defaultMenuFor: 'doc-search',
    editing: {
      onCreate: logAction('onCreate'),
      onRename: logAction('onRename'),
      onCreateDoc: logAction('onCreateDoc'),
      onArchiveDoc: logAction('onArchiveDoc'),
      onDeleteDoc: logAction('onDeleteDoc'),
    },
  },
};

export const WithSubfolders: Story = {
  name: 'With subfolders',
  args: {
    spaces: sampleSpacesWithSubfolders,
    activeListId: 'l-renewals',
    defaultMenuFor: 'f-contracts',
    editing: { onCreate: logAction('onCreate'), onRename: logAction('onRename'), onCreateDoc: logAction('onCreateDoc') },
  },
};

const moving = {
  onCreate: logAction('onCreate'),
  onRename: logAction('onRename'),
  onCreateDoc: logAction('onCreateDoc'),
  onArchiveDoc: logAction('onArchiveDoc'),
  onDeleteDoc: logAction('onDeleteDoc'),
  onMove: logAction('onMove'),
  localOnlySpaceIds: sampleLocalOnlySpaceIds,
};

export const DraggingInside: Story = {
  name: 'Dragging inside',
  args: {
    spaces: sampleSpacesWithLocalOnly,
    editing: moving,
    movePreview: { subject: { kind: 'list', id: 'l-ideas' }, over: { kind: 'folder', id: 'f-research' }, zone: 'inside' },
  },
};

export const DraggingBetweenSiblings: Story = {
  name: 'Dragging between siblings',
  args: {
    spaces: sampleSpacesWithLocalOnly,
    editing: moving,
    movePreview: { subject: { kind: 'list', id: 'l-interface' }, over: { kind: 'list', id: 'l-backend' }, zone: 'before' },
  },
};

export const InvalidTarget: Story = {
  name: 'Invalid destination',
  args: {
    spaces: sampleSpacesWithLocalOnly,
    editing: moving,
    movePreview: { subject: { kind: 'folder', id: 'f-research' }, over: { kind: 'list', id: 'l-backend' }, zone: 'inside' },
  },
};

export const PolicyWarning: Story = {
  name: 'Policy notice',
  args: {
    spaces: sampleSpacesWithLocalOnly,
    editing: moving,
    defaultPolicyConfirm: {
      kind: 'folder',
      id: 'f-research',
      parent: { kind: 'space', id: 'sp-journal' },
      beforeId: 'f-health',
      afterId: null,
      policyChange: { fromLocalOnly: false, toLocalOnly: true },
    },
  },
};
