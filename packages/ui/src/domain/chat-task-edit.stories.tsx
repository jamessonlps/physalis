import { chatTaskEdit, chatTaskEditSecond, chatTaskEditUndone } from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatTaskEdit } from './chat-task-edit';

const meta = {
  title: 'Domain/ChatTaskEdit',
  component: ChatTaskEdit,
  args: {
    edit: chatTaskEdit,
    onUndo: logAction('onUndo'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatTaskEdit>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Applied: Story = {};

export const Undoing: Story = { args: { undoing: true } };

export const Undone: Story = { args: { edit: chatTaskEditUndone } };

export const WithError: Story = {
  name: 'With error',
  args: { error: "The task changed after this edit. Nothing was undone, so that change isn't lost." },
};

export const ReadOnly: Story = {
  name: 'Read only',
  render: ({ edit }) => <ChatTaskEdit edit={edit} />,
};

export const LongTitle: Story = { name: 'Long Title', args: { edit: chatTaskEditSecond } };
