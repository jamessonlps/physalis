import type { ChatContextItem, ChatProvider } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import type { ConversationRead } from './chat';
import { addContextItem, chatSelectionOf, contextToSend, feedbackIn, newChatId, NO_SELECTION, removeContextItem } from './chat-client';

const PROVIDERS: ChatProvider[] = [
  { id: 'ollama', name: 'Local', kind: 'local', models: [{ id: 'llama3.1', name: 'Llama 3.1' }], unavailable: "Ollama isn't running on this machine." },
  { id: 'empty', name: 'No model', kind: 'cloud', models: [] },
  { id: 'anthropic', name: 'Cloud A', kind: 'cloud', models: [{ id: 'a1', name: 'A1' }, { id: 'a2', name: 'A2' }] },
];

const TASK: ChatContextItem = { kind: 'task', id: 't-1', label: 'Review contract', hint: 'TASK-12' };
const LIST: ChatContextItem = { kind: 'list', id: 't-1', label: 'Backlog' };
const UPLOADING: ChatContextItem = { kind: 'file', id: 'local-1', label: 'a.txt', upload: { status: 'uploading', progress: 10, error: null } };

describe('[web-api:chat-web-client] the chat client state', () => {
  it('[web-api:chat-web-client] the selection is the person’s, otherwise the conversation’s (if it still exists), otherwise the first available model', () => {
    const chosen = { providerId: 'ollama', modelId: 'llama3.1' };
    expect(chatSelectionOf(chosen, { providerId: 'anthropic', modelId: 'a2' }, PROVIDERS)).toBe(chosen);
    expect(chatSelectionOf(null, { providerId: 'anthropic', modelId: 'a2' }, PROVIDERS)).toEqual({ providerId: 'anthropic', modelId: 'a2' });
    expect(chatSelectionOf(null, { providerId: 'anthropic', modelId: 'retired' }, PROVIDERS)).toEqual({ providerId: 'anthropic', modelId: 'a1' });
    expect(chatSelectionOf(null, null, PROVIDERS)).toEqual({ providerId: 'anthropic', modelId: 'a1' });
    expect(chatSelectionOf(null, null, [])).toBe(NO_SELECTION);
  });

  it('[web-api:chat-workspace-default] the workspace default comes after the choice and the conversation and before the first available one, and an unavailable provider or a model that left the catalog is ignored', () => {
    const chosen = { providerId: 'ollama', modelId: 'llama3.1' };
    const standard = { providerId: 'anthropic', modelId: 'a2' };
    expect(chatSelectionOf(chosen, null, PROVIDERS, standard)).toBe(chosen);
    expect(chatSelectionOf(null, { providerId: 'anthropic', modelId: 'a1' }, PROVIDERS, standard)).toEqual({ providerId: 'anthropic', modelId: 'a1' });
    expect(chatSelectionOf(null, null, PROVIDERS, standard)).toEqual(standard);
    expect(chatSelectionOf(null, null, PROVIDERS, { providerId: 'ollama', modelId: 'llama3.1' })).toEqual({ providerId: 'anthropic', modelId: 'a1' });
    expect(chatSelectionOf(null, null, PROVIDERS, { providerId: 'anthropic', modelId: 'retired' })).toEqual({ providerId: 'anthropic', modelId: 'a1' });
    expect(chatSelectionOf(null, null, PROVIDERS, null)).toEqual({ providerId: 'anthropic', modelId: 'a1' });
  });

  it('[web-api:chat-web-client] the context does not repeat kind:id, removes by kind:id, and what goes in the question does not carry the items with upload', () => {
    const once = addContextItem([], TASK);
    expect(addContextItem(once, { ...TASK, label: 'Another label' })).toBe(once);
    const both = addContextItem(once, LIST);
    expect(both).toEqual([TASK, LIST]);
    expect(removeContextItem(both, { kind: 'task', id: 't-1' })).toEqual([LIST]);
    expect(contextToSend([TASK, UPLOADING, { ...UPLOADING, id: 'local-2', upload: { status: 'failed', progress: 0, error: 'The upload failed.' } }, LIST])).toEqual([TASK, LIST]);
  });

  it('[web-api:chat-web-client] the ids are new UUIDs on each request', () => {
    const first = newChatId();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newChatId()).not.toBe(first);
  });

  it('[web-api:chat-web-rate] the rating of a message is read from the cached conversation (the swap, on any page, is in chat-pages.ts)', () => {
    const read: ConversationRead = {
      conversation: { id: 'c', title: 'Deadlines', messages: [{ id: 'm1', role: 'assistant', markdown: 'x', createdAt: '2026-11-19T12:00:00.000Z', feedback: { rating: 'up' } }] },
      selection: null,
      earlierCursor: null,
      failures: {},
    };
    expect(feedbackIn(read, 'm1')).toEqual({ rating: 'up' });
    expect(feedbackIn(read, 'another')).toBeNull();
    expect(feedbackIn(undefined, 'm1')).toBeNull();
  });
});
