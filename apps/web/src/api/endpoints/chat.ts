import type { ChatFeedbackReason, ChatContextItem, ChatSelection } from '@physalis/ui';
import {
  DeleteConversationResponse,
  ChatRatingResponse,
  type ChatFeedbackReason as ApiFeedbackReason,
  type ChatHere,
  type ChatContextRef,
  type ChatStreamEvent,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';
import { openChatStream, type ChatStreamOptions } from '../realtime/chat-stream';

export const chatPath = (workspaceId: string, ...segments: string[]) => workspacePath(workspaceId, 'chat', ...segments);

const REASON_TO_API: Record<ChatFeedbackReason, ApiFeedbackReason> = {
  'not-found': 'not_found',
  'wrong-source': 'wrong_source',
  'missing-context': 'missing_context',
  'wrong-reasoning': 'wrong_reasoning',
  outdated: 'outdated',
  other: 'other',
};

export function toApiFeedbackReason(reason: ChatFeedbackReason): ApiFeedbackReason {
  return REASON_TO_API[reason];
}

export async function deleteConversation(client: ApiClient, workspaceId: string, conversationId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: chatPath(workspaceId, 'conversations', conversationId), schema: DeleteConversationResponse });
}

export const ratingPath = (workspaceId: string, conversationId: string, messageId: string) => chatPath(workspaceId, 'conversations', conversationId, 'messages', messageId, 'rating');

export async function unrateAnswer(client: ApiClient, workspaceId: string, conversationId: string, messageId: string): Promise<void> {
  await client.write({ method: 'DELETE', path: ratingPath(workspaceId, conversationId, messageId), schema: ChatRatingResponse });
}

export interface ChatQuestion {
  messageId: string;
  text: string;
  context: readonly Pick<ChatContextItem, 'kind' | 'id'>[];
  selection: ChatSelection;
  here: ChatHere | null;
}

const contextRefsOf = (context: readonly Pick<ChatContextItem, 'kind' | 'id'>[]): ChatContextRef[] => context.map((item) => ({ kind: item.kind, id: item.id }));

const hereBody = (here: ChatHere | null) => (here === null ? {} : { here });

function questionBody(question: ChatQuestion) {
  return {
    messageId: question.messageId,
    text: question.text,
    context: contextRefsOf(question.context),
    provider: question.selection.providerId,
    model: question.selection.modelId,
    ...hereBody(question.here),
  };
}

export function sendQuestion(
  workspaceId: string,
  conversationId: string,
  question: ChatQuestion,
  options: ChatStreamOptions & { signal?: AbortSignal } = {},
): Promise<AsyncGenerator<ChatStreamEvent>> {
  const { signal, ...rest } = options;
  return openChatStream({ path: chatPath(workspaceId, 'conversations', conversationId, 'messages'), body: questionBody(question), ...withSignal(signal) }, rest);
}

export function sendFirstQuestion(workspaceId: string, question: ChatQuestion, options: ChatStreamOptions & { signal?: AbortSignal } = {}): Promise<AsyncGenerator<ChatStreamEvent>> {
  const { signal, ...rest } = options;
  return openChatStream({ path: chatPath(workspaceId, 'messages'), body: questionBody(question), ...withSignal(signal) }, rest);
}

export function retryAnswer(
  workspaceId: string,
  conversationId: string,
  answerId: string,
  selection: ChatSelection,
  here: ChatHere | null,
  options: ChatStreamOptions & { signal?: AbortSignal } = {},
): Promise<AsyncGenerator<ChatStreamEvent>> {
  const body = { answerId, provider: selection.providerId, model: selection.modelId, ...hereBody(here) };
  const { signal, ...rest } = options;
  return openChatStream({ path: chatPath(workspaceId, 'conversations', conversationId, 'retry'), body, ...withSignal(signal) }, rest);
}
