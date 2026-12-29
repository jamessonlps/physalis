import { chatDocArchived, chatDocArchivedUndone, chatDocGone, chatDocTrashed } from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatDocAction } from './chat-doc-action';

const meta = {
  title: 'Domain/ChatDocAction',
  component: ChatDocAction,
  args: {
    action: chatDocArchived,
    onUndo: logAction('onUndo'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatDocAction>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Archived: Story = {};

export const InTrash: Story = { name: 'In Trash', args: { action: chatDocTrashed } };

export const Undone: Story = { args: { action: chatDocArchivedUndone } };

export const MissingDoc: Story = { name: 'Doc that vanished', args: { action: chatDocGone } };

export const WithError: Story = {
  name: 'With error',
  args: { error: "The doc changed after this action. Nothing was undone, so that change isn't lost." },
};
