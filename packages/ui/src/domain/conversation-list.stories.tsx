import { useState } from 'react';

import { chatHistory, chatNow } from '#fixtures/chat';
import type { ChatConversationSummary } from '#lib/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ConversationList, type ConversationListProps } from './conversation-list';

function Live(props: ConversationListProps) {
  const [items, setItems] = useState<ChatConversationSummary[]>(props.conversations);
  return (
    <div className="h-dvh max-w-chat p-3">
      <ConversationList
        {...props}
        conversations={items}
        onRename={(id, title) => {
          setItems((current) => current.map((item) => (item.id === id ? { ...item, title } : item)));
          props.onRename(id, title);
        }}
        onDelete={(id) => {
          setItems((current) => current.filter((item) => item.id !== id));
          props.onDelete(id);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/ConversationList',
  component: ConversationList,
  args: {
    conversations: chatHistory,
    activeId: 'c-semresp',
    now: chatNow,
    onOpen: logAction('onOpen'),
    onNew: logAction('onNew'),
    onRename: logAction('onRename'),
    onDelete: logAction('onDelete'),
  },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof ConversationList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithSearch: Story = { name: 'With search', args: { defaultQuery: 'search' } };

export const NoResults: Story = { name: 'Search with no results', args: { defaultQuery: 'kubernetes' } };

export const Empty: Story = { args: { conversations: [], activeId: null } };

export const Renaming: Story = { args: { defaultRenamingId: 'c-search' } };

export const OpenMenu: Story = { name: 'Menu open', args: { defaultMenuFor: 'c-search' } };

export const Deleting: Story = { args: { defaultDeletingId: 'c-search' } };

export const NoOpenConversation: Story = { name: 'No open conversation', args: { activeId: null } };

export const Loading: Story = { args: { state: 'loading', conversations: [] } };

export const LoadFailed: Story = { name: 'Error loading', args: { state: 'error', conversations: [], onReload: logAction('onReload') } };

export const WithMorePages: Story = {
  name: 'With more pages',
  args: { hasMore: true, moreState: 'idle', onLoadMore: logAction('onLoadMore') },
};

export const LoadingMore: Story = {
  name: 'Loading more',
  args: { hasMore: true, moreState: 'loading', onLoadMore: logAction('onLoadMore') },
};

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { hasMore: true, moreState: 'error', onLoadMore: logAction('onLoadMore') },
};
