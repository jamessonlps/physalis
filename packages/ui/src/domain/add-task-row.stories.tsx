import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AddTaskRow } from './add-task-row';

const meta = {
  title: 'Domain/AddTaskRow',
  component: AddTaskRow,
  args: { statusName: 'To do', onCreate: logAction('onCreate') },
  decorators: [
    (Story) => (
      <div className="max-w-3xl border-t border-border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AddTaskRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };
