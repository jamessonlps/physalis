import { useState } from 'react';

import { chatContextOptions, chatContextSelected, chatContextUploading, chatProviders, chatSelection } from '#fixtures/chat';
import { contextKey, type ChatContextItem, type ChatSelection } from '#lib/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ChatComposer, type ChatComposerProps } from './chat-composer';

function Live(props: ChatComposerProps) {
  const [context, setContext] = useState<ChatContextItem[]>(props.context);
  const [selection, setSelection] = useState<ChatSelection>(props.selection);
  return (
    <div className="flex h-dvh max-w-chat flex-col justify-end p-3">
      <ChatComposer
        {...props}
        context={context}
        selection={selection}
        onAddContext={(item) => {
          setContext((current) => [...current, item]);
          props.onAddContext(item);
        }}
        onRemoveContext={(item) => {
          setContext((current) => current.filter((entry) => contextKey(entry) !== contextKey(item)));
          props.onRemoveContext(item);
        }}
        onSelectionChange={(next) => {
          setSelection(next);
          props.onSelectionChange(next);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/ChatComposer',
  component: ChatComposer,
  args: {
    onSend: logAction('onSend'),
    onStop: logAction('onStop'),
    context: [],
    contextOptions: chatContextOptions,
    onAddContext: logAction('onAddContext'),
    onRemoveContext: logAction('onRemoveContext'),
    onAttachFiles: logAction('onAttachFiles'),
    providers: chatProviders,
    selection: chatSelection,
    onSelectionChange: logAction('onSelectionChange'),
  },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof ChatComposer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Typing: Story = {
  args: { defaultValue: 'Which Backend tasks have no assignee and are due this week?' },
};

export const MultipleLines: Story = {
  name: 'Multiple lines',
  args: { defaultValue: 'Compare the two approaches:\n1. lexical search with unaccent\n2. vector search with pgvector\nAnd say which one cites the sources better.' },
};

export const WithContext: Story = {
  name: 'With context',
  args: { context: chatContextSelected, defaultValue: 'Summarize what TASK-135 asks for.' },
};

export const Replying: Story = { args: { generating: true, defaultValue: '' } };

export const LimitReached: Story = {
  name: 'Limit reached',
  args: { blockedReason: 'Limit reached. Choose another model to continue.' },
};

export const ContextMenu: Story = { name: 'Context menu open', args: { defaultContextOpen: true } };

export const ModelsMenu: Story = { name: 'Model menu open', args: { defaultModelOpen: true } };

export const UploadingFile: Story = {
  name: 'Uploading file',
  args: { context: chatContextUploading, defaultValue: "Summarize the client's proposal." },
};
