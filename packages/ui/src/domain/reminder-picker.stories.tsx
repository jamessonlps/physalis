import { NOW, TODAY } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ReminderPicker } from './reminder-picker';

const meta = {
  title: 'Domain/ReminderPicker',
  component: ReminderPicker,
  args: { dueDate: '2026-10-29', today: TODAY, now: NOW, onAdd: logAction('onAdd') },
  decorators: [
    (Story) => (
      <div className="h-96">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReminderPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Open: Story = { args: { defaultOpen: true } };

export const NoDueDate: Story = { name: 'No due date', args: { dueDate: null, defaultOpen: true } };
