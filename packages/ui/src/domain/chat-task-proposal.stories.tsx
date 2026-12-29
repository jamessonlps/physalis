import { useEffect, useState } from 'react';

import {
  chatProposalListOptions,
  chatTaskProposal,
  chatTaskProposalAccepted,
  chatTaskProposalDiscarded,
  chatTaskProposalNoList,
  chatTaskProposalReplacing,
  chatTaskProposalSuperseded,
  chatTaskProposalWithFiles,
} from '#fixtures/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatTaskProposal } from './chat-task-proposal';

const meta = {
  title: 'Domain/ChatTaskProposal',
  component: ChatTaskProposal,
  args: {
    proposal: chatTaskProposal,
    listOptions: chatProposalListOptions,
    onAccept: logAction('onAccept'),
    onDiscard: logAction('onDiscard'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-96 max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatTaskProposal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pending: Story = {};

export const PendingNoList: Story = { name: 'Pending with no list', args: { proposal: chatTaskProposalNoList } };

export const Accepting: Story = { args: { deciding: true } };

export const WithError: Story = {
  name: 'With error',
  args: { error: "Couldn't create the tasks. Nothing was created. Try again." },
};

export const Accepted: Story = { args: { proposal: chatTaskProposalAccepted } };

export const Discarded: Story = { args: { proposal: chatTaskProposalDiscarded } };

export const WithFiles: Story = { name: 'With files', args: { proposal: chatTaskProposalWithFiles } };

export const ReplacesPrevious: Story = { name: 'Replaces the previous one', args: { proposal: chatTaskProposalReplacing } };

export const FileUnavailable: Story = {
  name: 'File unavailable',
  args: {
    proposal: chatTaskProposalWithFiles,
    error: 'A file in this proposal is no longer available. Nothing was created: ask Brain for a new proposal.',
  },
};

export const Superseded: Story = { name: 'Replaced', args: { proposal: chatTaskProposalSuperseded } };

export const ReadOnly: Story = {
  name: 'Read only',
  render: ({ proposal, listOptions }) => <ChatTaskProposal proposal={proposal} {...(listOptions ? { listOptions } : {})} />,
};

export const ListArrivesLater: Story = {
  name: 'List arrives later',
  render: function Render(args) {
    const [options, setOptions] = useState<typeof chatProposalListOptions>([]);
    useEffect(() => {
      setOptions(chatProposalListOptions);
    }, []);
    return <ChatTaskProposal {...args} listOptions={options} />;
  },
};
