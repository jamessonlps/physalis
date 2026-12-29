import { defaultView, sampleTags } from '#fixtures/tasks';
import { organizeFields, sampleViews, savedListView } from '#fixtures/organize';
import { changedSettings } from '#lib/organize';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { UnsavedViewBar, ViewTabs } from './view-tabs';

const meta = {
  title: 'Domain/ViewTabs',
  component: ViewTabs,
  args: {
    views: sampleViews,
    activeId: 'list',
    listId: 'l-backend',
    fields: organizeFields,
    tags: sampleTags,
    onCreate: logAction('onCreate'),
    onRename: logAction('onRename'),
    onDuplicate: logAction('onDuplicate'),
    onDelete: logAction('onDelete'),
  },
} satisfies Meta<typeof ViewTabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const ActiveSavedView: Story = { name: 'Active saved view', args: { activeId: savedListView.id } };

export const WithChanges: Story = { name: 'With unsaved changes', args: { dirty: true } };

export const SourceOnly: Story = {
  name: 'List and Board only',
  render: (args) => <ViewTabs views={sampleViews.slice(0, 2)} activeId={args.activeId} listId={args.listId} />,
};

export const OpenMenu: Story = { name: 'View menu open', args: { activeId: savedListView.id, defaultMenuOpen: true } };

const changed = changedSettings(defaultView, { ...defaultView, groupBy: 'type', sort: 'due', columns: ['priority', 'due'] });

export const ChangesWarning: Story = {
  name: 'Unsaved changes notice',
  render: () => (
    <div className="max-w-3xl">
      <UnsavedViewBar
        viewName="List"
        changes={changed}
        onSave={logAction('onSave')}
        onDiscard={logAction('onDiscard')}
        onSaveAsNew={logAction('onSaveAsNew')}
      />
    </div>
  ),
};

export const NamingNewView: Story = {
  name: 'Save as new view',
  render: () => (
    <div className="min-h-64 max-w-3xl">
      <UnsavedViewBar
        viewName="List"
        changes={changed}
        defaultNaming
        onSave={logAction('onSave')}
        onDiscard={logAction('onDiscard')}
        onSaveAsNew={logAction('onSaveAsNew')}
      />
    </div>
  ),
};
