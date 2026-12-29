import { contextKey, findChatModel, formatBytes, type ChatContextItem, type ChatFeedback, type ChatProvider, type ChatSelection } from '@physalis/ui';

import type { UploadEntry } from './attachment-uploads';
import type { ConversationRead } from './chat';

export const NO_SELECTION: ChatSelection = { providerId: '', modelId: '' };

export function chatSelectionOf(
  chosen: ChatSelection | null,
  conversation: ChatSelection | null,
  providers: readonly ChatProvider[],
  workspaceDefault: ChatSelection | null = null,
): ChatSelection {
  if (chosen !== null) return chosen;
  if (conversation !== null && findChatModel([...providers], conversation) !== null) return conversation;
  if (workspaceDefault !== null) {
    const found = findChatModel([...providers], workspaceDefault);
    if (found !== null && found.provider.unavailable === undefined) return workspaceDefault;
  }
  for (const provider of providers) {
    const model = provider.unavailable === undefined ? provider.models[0] : undefined;
    if (model !== undefined) return { providerId: provider.id, modelId: model.id };
  }
  return NO_SELECTION;
}

export function addContextItem(context: readonly ChatContextItem[], item: ChatContextItem): readonly ChatContextItem[] {
  return context.some((entry) => contextKey(entry) === contextKey(item)) ? context : [...context, item];
}

export function removeContextItem(context: readonly ChatContextItem[], item: Pick<ChatContextItem, 'kind' | 'id'>): readonly ChatContextItem[] {
  return context.filter((entry) => contextKey(entry) !== contextKey(item));
}

export function contextToSend(context: readonly ChatContextItem[]): ChatContextItem[] {
  return context.filter((item) => item.upload === undefined);
}

export function contextWithUploads(context: readonly ChatContextItem[], entries: readonly UploadEntry[]): ChatContextItem[] {
  return [
    ...context,
    ...entries.map(
      (entry): ChatContextItem => ({
        kind: 'file',
        id: entry.localId,
        label: entry.file.name,
        hint: formatBytes(entry.file.size),
        upload: { status: entry.status, progress: entry.progress, error: entry.error },
      }),
    ),
  ];
}

export function newChatId(): string {
  return crypto.randomUUID();
}

export function feedbackIn(read: ConversationRead | null | undefined, messageId: string): ChatFeedback | null {
  return read?.conversation.messages.find((message) => message.id === messageId)?.feedback ?? null;
}
