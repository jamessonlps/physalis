import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ConfirmDialog } from './confirm-dialog';

const meta = {
  title: 'Primitives/ConfirmDialog',
  component: ConfirmDialog,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    title: 'End the Claude Code session?',
    description:
      'The agent loses write permission immediately. What it has already created stays in place and can be undone later in Undo import.',
    confirmLabel: 'End session',
    cancelLabel: 'Continue session',
    onConfirm: logAction('onConfirm'),
  },
} satisfies Meta<typeof ConfirmDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Destructive: Story = {};

export const Confirming: Story = { args: { pending: true } };
