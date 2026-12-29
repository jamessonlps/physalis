import { videoStatusItems } from '#fixtures/statuses';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DeleteStatusDialog } from './delete-status-dialog';

const [, script, recording, , review] = videoStatusItems;

const meta = {
  title: 'Domain/DeleteStatusDialog',
  component: DeleteStatusDialog,
  args: {
    status: recording ?? null,
    statuses: videoStatusItems,
    onOpenChange: logAction('onOpenChange'),
    onConfirm: logAction('onConfirm'),
  },
} satisfies Meta<typeof DeleteStatusDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithTasks: Story = { name: 'With tasks' };

export const NoTasks: Story = { name: 'Without tasks', args: { status: review ?? null } };

export const NoOtherInGroup: Story = {
  name: 'No other in the group',
  args: { status: script ?? null, statuses: videoStatusItems.filter((status) => status.id === 'v-script' || status.group !== 'active') },
};

export const WithError: Story = {
  name: 'With error',
  args: { error: 'The status changed while you were deleting. Nothing was changed. Check the list and try again.' },
};

export const Deleting: Story = { args: { busy: true } };
