import {
  formatBytes,
  type ChatProvider,
  type ChatSelection,
  type ChatConversationSummary,
  type ChatConversation,
  type ChatFeedback,
  type ChatContextItem,
} from '@physalis/ui';
import {
  ListAiProvidersOutput,
  ListConversationsOutput,
  ChatConversationOutput,
  ChatConversationSummary as ApiConversationSummary,
  ChatRatingResponse,
  ChatContextOptionsOutput,
  type ChatErrorCode,
  type ChatRateInput,
  type ChatContextKind,
  type Attachment as ApiAttachment,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { workspacePath, withSignal } from '../core/paths';
import { linkAttachment, discardFile, fetchAttachments } from '../endpoints/attachments';
import { chatPath, toApiFeedbackReason, ratingPath, unrateAnswer } from '../endpoints/chat';
import { chatProvidersOf, conversationSummaryOf, chatMessageOf, feedbackOf, contextItemOf } from '../mappers/chat';
import { issueOf, type ChatBudgets } from '../presenters/chat';
import { createUploadQueue, type UploadQueueDeps, type UploadQueue } from './attachment-uploads';

export interface ChatCatalog {
  providers: ChatProvider[];
  budgets: ChatBudgets;
  workspaceDefault: ChatSelection | null;
}

export async function fetchChatProviders(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<ChatCatalog> {
  const output = await client.read({ path: workspacePath(workspaceId, 'ai', 'providers'), schema: ListAiProvidersOutput, ...withSignal(signal) });
  const budgets: Record<string, { limitMicros: number; resetsAt: string }> = {};
  for (const provider of output.providers) budgets[provider.id] = { limitMicros: provider.budget.limitMicros, resetsAt: provider.budget.resetsAt };
  const ref = output.appModels.cloud.ref ?? output.appModels.local.ref;
  return { providers: chatProvidersOf(output.providers), budgets, workspaceDefault: ref === null ? null : { providerId: ref.provider, modelId: ref.model } };
}

export interface ConversationPage {
  items: ChatConversationSummary[];
  nextCursor: string | null;
}

export async function fetchConversations(client: ApiClient, workspaceId: string, cursor: string | null, signal?: AbortSignal): Promise<ConversationPage> {
  const output = await client.read({ path: chatPath(workspaceId, 'conversations'), query: { cursor }, schema: ListConversationsOutput, ...withSignal(signal) });
  return { items: output.items.map(conversationSummaryOf), nextCursor: output.nextCursor };
}

export interface ConversationRead {
  conversation: ChatConversation;
  selection: ChatSelection | null;
  earlierCursor: string | null;
  failures: Readonly<Record<string, { code: ChatErrorCode; providerId: string | null }>>;
}

export async function fetchConversation(client: ApiClient, workspaceId: string, conversationId: string, before: string | null, signal?: AbortSignal): Promise<ConversationRead | null> {
  let output: ChatConversationOutput;
  try {
    output = await client.read({ path: chatPath(workspaceId, 'conversations', conversationId), query: { before }, schema: ChatConversationOutput, ...withSignal(signal) });
  } catch (error) {
    if (isApiError(error) && error.kind === 'not-found') return null;
    throw error;
  }
  const failures: Record<string, { code: ChatErrorCode; providerId: string | null }> = {};
  for (const message of output.messages) if (message.errorCode !== undefined) failures[message.id] = { code: message.errorCode, providerId: message.provider ?? null };
  return {
    conversation: { id: output.id, title: output.title, messages: output.messages.map((message) => chatMessageOf(message, { workspaceId })) },
    selection: output.selection === null ? null : { providerId: output.selection.provider, modelId: output.selection.model },
    earlierCursor: output.earlierCursor,
    failures,
  };
}

export async function createConversation(client: ApiClient, workspaceId: string, title?: string): Promise<ChatConversationSummary> {
  const summary = await client.write({ method: 'POST', path: chatPath(workspaceId, 'conversations'), body: title === undefined ? {} : { title }, schema: ApiConversationSummary });
  return conversationSummaryOf(summary);
}

export async function renameConversation(client: ApiClient, workspaceId: string, conversationId: string, title: string): Promise<ChatConversationSummary> {
  const summary = await client.write({ method: 'PATCH', path: chatPath(workspaceId, 'conversations', conversationId), body: { title }, schema: ApiConversationSummary });
  return conversationSummaryOf(summary);
}

export async function rateAnswer(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, feedback: ChatFeedback): Promise<ChatFeedback | null> {
  const note = feedback.note?.trim() ?? '';
  const body: ChatRateInput =
    feedback.rating === 'up'
      ? { rating: 'up' }
      : { rating: 'down', ...(feedback.reason === undefined ? {} : { reason: toApiFeedbackReason(feedback.reason) }), ...(note === '' ? {} : { note }) };
  const response = await client.write({ method: 'PUT', path: ratingPath(workspaceId, conversationId, messageId), body, schema: ChatRatingResponse });
  return feedbackOf(response.feedback);
}

export async function fetchContextOptions(
  client: ApiClient,
  workspaceId: string,
  request: { q?: string; kind?: ChatContextKind; limit?: number },
  signal?: AbortSignal,
): Promise<ChatContextItem[]> {
  const q = request.q?.trim() ?? '';
  const output = await client.read({
    path: chatPath(workspaceId, 'context-options'),
    query: { q: q === '' ? null : q, kind: request.kind, limit: request.limit },
    schema: ChatContextOptionsOutput,
    ...withSignal(signal),
  });
  return output.items.map(contextItemOf);
}

export type RateOutcome = { ok: true; feedback: ChatFeedback | null } | { ok: false; reason: 'reviewed' | 'failed'; error: unknown };

export async function rateOutcome(client: ApiClient, workspaceId: string, conversationId: string, messageId: string, feedback: ChatFeedback | null): Promise<RateOutcome> {
  try {
    if (feedback === null) {
      await unrateAnswer(client, workspaceId, conversationId, messageId);
      return { ok: true, feedback: null };
    }
    return { ok: true, feedback: await rateAnswer(client, workspaceId, conversationId, messageId, feedback) };
  } catch (error) {
    return { ok: false, reason: issueOf(error, ['rating_reviewed']) === undefined ? 'failed' : 'reviewed', error };
  }
}

export function createChatUploadQueue(
  client: ApiClient,
  workspaceId: string,
  conversationId: string,
  deps: { onFile: (item: ChatContextItem) => void; newId: () => string; upload: UploadQueueDeps<ApiAttachment>['upload'] },
): UploadQueue {
  return createUploadQueue<ApiAttachment>({
    upload: deps.upload,
    link: (fileId) => linkAttachment(client, workspaceId, conversationId, fileId),
    discard: (fileId) => discardFile(client, workspaceId, fileId),
    findLinked: async (fileId) => (await fetchAttachments(client, workspaceId, conversationId)).find((attachment) => attachment.file.id === fileId) ?? null,
    onLinked: (attachment) => {
      deps.onFile({ kind: 'file', id: attachment.file.id, label: attachment.file.name, hint: formatBytes(attachment.file.sizeBytes) });
    },
    newId: deps.newId,
  });
}
