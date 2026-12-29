import { sampleReminders } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ReminderList } from './reminder-list';

const meta = {
  title: 'Domain/ReminderList',
  component: ReminderList,
  args: { reminders: sampleReminders, onRemove: logAction('onRemove'), onRetry: logAction('onRetry') },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReminderList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'All states' };

export const Scheduled: Story = { args: { reminders: sampleReminders.slice(0, 1) } };

export const ReadOnly: Story = {
  name: 'Read-only',
  render: (args) => <ReminderList reminders={args.reminders} />,
};

export const ClosedTask: Story = {
  name: 'Closed task',
  args: {
    taskClosed: true,
    reminders: [
      { id: 'rem-closed', trigger: { kind: 'before-due', daysBefore: 1, time: '09:00' }, fireAt: null, state: 'scheduled', sentAt: null, error: null },
      ...sampleReminders.slice(1, 2),
    ],
  },
};
