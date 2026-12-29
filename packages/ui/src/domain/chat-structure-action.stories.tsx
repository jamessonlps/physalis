import {
  chatStructureDocMoved,
  chatStructureFolderCreated,
  chatStructureFolderCreatedUndone,
  chatStructureListMoved,
  chatStructureListMovedUndone,
  chatStructureLongPath,
  chatStructureSpaceReordered,
} from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatStructureAction } from './chat-structure-action';

const meta = {
  title: 'Domain/ChatStructureAction',
  component: ChatStructureAction,
  args: {
    action: chatStructureFolderCreated,
    onUndo: logAction('onUndo'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatStructureAction>;

export default meta;
type Story = StoryObj<typeof meta>;

export const FolderCreated: Story = { name: 'Folder created' };

export const ListMoved: Story = { name: 'List moved', args: { action: chatStructureListMoved } };

export const DocMoved: Story = { name: 'Doc moved', args: { action: chatStructureDocMoved } };

export const SpaceReordered: Story = { name: 'Space reordered', args: { action: chatStructureSpaceReordered } };

export const Undoing: Story = { args: { action: chatStructureListMoved, undoing: true } };

export const Undone: Story = { args: { action: chatStructureListMovedUndone } };

export const CreationUndone: Story = { name: 'Creation undone', args: { action: chatStructureFolderCreatedUndone } };

export const WithError: Story = {
  name: 'With error',
  args: { action: chatStructureListMoved, error: "This changed after the action. Nothing was undone, so that change isn't lost." },
};

export const ReadOnly: Story = {
  name: 'Read only',
  render: ({ action }) => <ChatStructureAction action={action} />,
};

export const LongPath: Story = { name: 'Long path', args: { action: chatStructureLongPath } };
