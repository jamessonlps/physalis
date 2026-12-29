import { useState } from 'react';

import { chatContextOptions, chatContextSearchResults, chatContextSelected, chatContextUploadFailed, chatContextUploading } from '#fixtures/chat';
import { contextKey, type ChatContextItem } from '#lib/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ContextChips, ContextPicker, type ContextPickerProps } from './context-picker';

function Live(props: ContextPickerProps) {
  const [selected, setSelected] = useState<ChatContextItem[]>(props.selected);
  const remove = (item: ChatContextItem) => {
    setSelected((current) => current.filter((entry) => contextKey(entry) !== contextKey(item)));
  };
  return (
    <div className="flex h-dvh flex-col justify-end gap-2 p-3">
      <ContextChips items={selected} onRemove={remove} />
      <div>
        <ContextPicker
          {...props}
          selected={selected}
          onAdd={(item) => {
            setSelected((current) => [...current, item]);
            props.onAdd(item);
          }}
          onRemove={remove}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Domain/ContextPicker',
  component: ContextPicker,
  args: {
    options: chatContextOptions,
    selected: [],
    onAdd: logAction('onAdd'),
    onAttachFiles: logAction('onAttachFiles'),
  },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof ContextPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { defaultOpen: true } };

export const WithContext: Story = {
  name: 'With items in context',
  args: { defaultOpen: true, selected: chatContextSelected },
};

export const Search: Story = { name: 'With search', args: { defaultOpen: true, defaultQuery: 'backend' } };

export const NoResult: Story = { name: 'Search with no result', args: { defaultOpen: true, defaultQuery: 'zzz' } };

export const SoChips: Story = {
  name: 'Chips only',
  render: () => (
    <div className="max-w-chat">
      <ContextChips items={chatContextSelected} onRemove={logAction('onRemove')} />
    </div>
  ),
};

export const ReadOnlyChips: Story = {
  name: 'Chips without remove',
  render: () => (
    <div className="max-w-chat">
      <ContextChips items={chatContextSelected} />
    </div>
  ),
};

export const SearchingOnServer: Story = {
  name: 'Searching the server',
  args: { defaultOpen: true, defaultQuery: 'contract', options: chatContextSearchResults, onQueryChange: logAction('onQueryChange'), loading: true },
};

export const SearchFailed: Story = {
  name: 'Search error',
  args: {
    defaultOpen: true,
    defaultQuery: 'contract',
    options: [],
    selected: chatContextSelected,
    onQueryChange: logAction('onQueryChange'),
    error: true,
    onRetry: logAction('onRetry'),
  },
};

export const FileUploading: Story = { name: 'File uploading', args: { selected: chatContextUploading } };

export const SendFailed: Story = { name: 'Upload that failed', args: { selected: chatContextUploadFailed } };
