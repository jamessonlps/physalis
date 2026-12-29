import {
  chatDocEditApplied,
  chatDocEditFailed,
  chatDocEditGone,
  chatDocEditPending,
  chatDocEditUndoFailed,
  chatDocEditUndoing,
  chatDocEditUndone,
  chatDocEditUndoneKept,
} from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatDocEdit } from './chat-doc-edit';

const meta = {
  title: 'Domain/ChatDocEdit',
  component: ChatDocEdit,
  args: {
    edit: chatDocEditApplied,
    onUndo: logAction('onUndo'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatDocEdit>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EnteringDoc: Story = { name: 'Applying to doc', args: { edit: chatDocEditPending } };

export const Edited: Story = {};

export const NotEnteredDoc: Story = { name: 'Not applied to doc', args: { edit: chatDocEditFailed } };

export const Undoing: Story = { args: { edit: chatDocEditUndoing } };

export const Undone: Story = { args: { edit: chatDocEditUndone } };

export const UndoneWithKeptParts: Story = { name: 'Undone with passages that stayed', args: { edit: chatDocEditUndoneKept } };

export const UndoFailed: Story = { name: 'Undo that failed', args: { edit: chatDocEditUndoFailed } };

export const ChangedAfter: Story = {
  name: 'Changed after',
  args: { error: "The text changed after this edit. Check the doc's history." },
};

export const MissingDoc: Story = { name: 'Doc that vanished', args: { edit: chatDocEditGone } };

export const ReadOnly: Story = {
  name: 'Read only',
  render: (args) => <ChatDocEdit edit={args.edit} />,
};
