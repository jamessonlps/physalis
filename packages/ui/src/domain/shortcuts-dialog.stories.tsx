import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ShortcutsDialog } from './shortcuts-dialog';

const meta = {
  title: 'Domain/ShortcutsDialog',
  component: ShortcutsDialog,
  args: { open: true, onOpenChange: logAction('onOpenChange'), listenForShortcut: false },
} satisfies Meta<typeof ShortcutsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };
