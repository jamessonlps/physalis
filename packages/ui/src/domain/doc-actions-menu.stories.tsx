import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DocActionsMenu } from './doc-actions-menu';

const meta = {
  title: 'Domain/DocActionsMenu',
  component: DocActionsMenu,
  args: { docRef: 'DOC-12', onArchive: logAction('onArchive'), onDelete: logAction('onDelete') },
  decorators: [
    (Story) => (
      <div className="flex h-40 justify-end p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DocActionsMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Open: Story = { args: { defaultOpen: true } };

export const WithVersionHistory: Story = { name: 'With version history', args: { defaultOpen: true, onOpenHistory: logAction('onOpenHistory') } };
