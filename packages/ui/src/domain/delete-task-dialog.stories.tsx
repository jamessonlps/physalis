import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DeleteTaskDialog } from './delete-task-dialog';

const meta = {
  title: 'Domain/DeleteTaskDialog',
  component: DeleteTaskDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    task: { id: 't-104', ref: 'TASK-104', subtaskCount: 0 },
    onOpenChange: logAction('onOpenChange'),
    onConfirm: logAction('onConfirm'),
  },
} satisfies Meta<typeof DeleteTaskDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoSubtasks: Story = { name: 'Without subtasks' };

export const WithOneSubtask: Story = { name: 'With one subtask', args: { task: { id: 't-104', ref: 'TASK-104', subtaskCount: 1 } } };

export const WithSubtasks: Story = { name: 'With subtasks', args: { task: { id: 't-104', ref: 'TASK-104', subtaskCount: 3 } } };
