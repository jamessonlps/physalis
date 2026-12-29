import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CloseBlockingDialog } from './close-blocking-dialog';

const meta = {
  title: 'Domain/CloseBlockingDialog',
  component: CloseBlockingDialog,
  args: {
    task: { ref: 'TASK-104', title: 'Transactional quota of the creation session', blocking: 2 },
    onCancel: logAction('onCancel'),
    onConfirm: logAction('onConfirm'),
  },
} satisfies Meta<typeof CloseBlockingDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BlocksTwo: Story = { name: 'Blocks two tasks' };

export const BlocksOne: Story = {
  name: 'Blocks one task',
  args: { task: { ref: 'TASK-121', title: 'Lexical search without accents (unaccent)', blocking: 1 } },
};
