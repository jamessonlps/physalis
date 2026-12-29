import { useEffect } from 'react';

import { Toaster, toast } from '#components/toast';
import { TODAY, people, sampleFields, sampleTags, statuses } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { BulkActionBar } from './bulk-action-bar';

const meta = {
  title: 'Domain/BulkActionBar',
  component: BulkActionBar,
  parameters: { layout: 'fullscreen' },
  args: {
    count: 3,
    statuses,
    tags: sampleTags,
    fields: sampleFields.slice(0, 3),
    people,
    today: TODAY,
    onChange: logAction('onChange'),
    onMove: logAction('onMove'),
    onArchive: logAction('onArchive'),
    onClear: logAction('onClear'),
  },
  decorators: [
    (Story) => (
      <div className="flex min-h-96 flex-col justify-end px-4 pb-4 sm:px-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BulkActionBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const OneTask: Story = { name: 'A task', args: { count: 1 } };

export const ManyTasks: Story = { name: 'Many tasks (asks for confirmation)', args: { count: 12 } };

export const MenuStatus: Story = { name: 'Menu Status', args: { defaultMenu: 'status' } };

export const PriorityMenu: Story = { name: 'Priority menu', args: { defaultMenu: 'priority' } };

export const DatesMenu: Story = { name: 'Dates menu', args: { defaultMenu: 'dates' } };

export const TagsMenu: Story = { name: 'Tags menu', args: { defaultMenu: 'tags' } };

export const FieldsMenu: Story = { name: 'Custom fields menu', args: { defaultMenu: 'fields' } };

export const MoreMenu: Story = { name: 'More menu', args: { defaultMenu: 'more' } };

export const NoTagsOrFields: Story = { name: 'Without tags or fields', args: { tags: [], fields: [], people: [] } };

function ShowUndoToast() {
  useEffect(() => {
    const id = toast.success('3 tasks changed', { duration: Infinity, action: { label: 'Undo', onClick: () => undefined } });
    return () => {
      toast.dismiss(id);
    };
  }, []);
  return null;
}

export const WithUndoNotice: Story = {
  name: 'With the Undo notice',
  decorators: [
    (Story) => (
      <div className="flex min-h-screen flex-col justify-end">
        <Story />
      </div>
    ),
  ],
  render: (args) => (
    <>
      <BulkActionBar {...args} />
      <ShowUndoToast />
      <Toaster />
    </>
  ),
};
