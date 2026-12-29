import type { ChatStreamEvent } from '@physalis/contracts';
import type { ChatContextItem, ChatFailure, ChatMessageData, ChatToolCall } from '@physalis/ui';

import { chatMessageOf, chatToolCallOf, type ChatPlace } from '../mappers/chat';
import { chatFailureOfStream, chatRefusalOf, type ChatRefusal } from '../presenters/chat';
import type { ConversationRead } from '../workflows/chat';

export interface PendingQuestion {
  messageId: string;
  text: string;
  context: readonly ChatContextItem[];
}

export interface ChatLive {
  question: ChatMessageData | null;
  answer: ChatMessageData | null;
  started: boolean;
  failure: ChatFailure | null;
  pending: PendingQuestion | null;
  conversationId?: string;
}

export function questionMessageOf(question: PendingQuestion, createdAt: string): ChatMessageData {
  return {
    id: question.messageId,
    role: 'user',
    markdown: question.text,
    createdAt,
    ...(question.context.length === 0 ? {} : { context: [...question.context] }),
  };
}

export function placeholderAnswerOf(id: string, createdAt: string, model: string | undefined): ChatMessageData {
  return { id, role: 'assistant', status: 'streaming', markdown: '', createdAt, toolCalls: [], ...(model === undefined ? {} : { model }) };
}

function upsertTool(calls: readonly ChatToolCall[], call: ChatToolCall): ChatToolCall[] {
  return calls.some((item) => item.id === call.id) ? calls.map((item) => (item.id === call.id ? call : item)) : [...calls, call];
}

export function applyChatEvent(live: ChatLive, event: ChatStreamEvent, place: ChatPlace): ChatLive {
  switch (event.type) {
    case 'start': {
      const answer = live.answer ?? placeholderAnswerOf(event.assistantMessageId, event.userMessage.createdAt, undefined);
      return {
        ...live,
        question: live.question === null ? null : chatMessageOf(event.userMessage, place),
        answer: { ...answer, id: event.assistantMessageId, status: 'streaming' },
        started: true,
        failure: null,
        pending: null,
        conversationId: event.conversationId,
      };
    }
    case 'tool': {
      if (live.answer === null) return live;
      return { ...live, answer: { ...live.answer, toolCalls: upsertTool(live.answer.toolCalls ?? [], chatToolCallOf(event.call)) } };
    }
    case 'delta':
      return live.answer === null ? live : { ...live, answer: { ...live.answer, markdown: live.answer.markdown + event.text } };
    case 'done':
      return { ...live, answer: chatMessageOf(event.message, place), started: true };
    case 'failed':
      return { ...live, answer: chatMessageOf(event.message, place), started: true, failure: chatFailureOfStream(event.failure) };
  }
}

export function stoppedAnswerOf(answer: ChatMessageData): ChatMessageData {
  return { ...answer, status: 'stopped', ...(answer.toolCalls === undefined ? {} : { toolCalls: answer.toolCalls.filter((call) => call.status !== 'running') }) };
}

export function overlayMessages(messages: readonly ChatMessageData[], updates: readonly (ChatMessageData | null)[]): ChatMessageData[] {
  const result = [...messages];
  for (const update of updates) {
    if (update === null) continue;
    const index = result.findIndex((message) => message.id === update.id);
    if (index === -1) result.push(update);
    else result[index] = update;
  }
  return result;
}

export function liveMessagesOf(live: ChatLive): (ChatMessageData | null)[] {
  return [live.question, live.answer];
}

export type ChatTurnOutcome =
  | { kind: 'done' | 'failed'; live: ChatLive }
  | { kind: 'stopped'; live: ChatLive }
  | { kind: 'refused'; live: ChatLive; refusal: ChatRefusal; error: unknown }
  | { kind: 'cut'; live: ChatLive };

export interface ChatTurn {
  live: ChatLive;
  place: ChatPlace;
  open: () => Promise<AsyncGenerator<ChatStreamEvent>>;
  signal: AbortSignal;
  onChange: (live: ChatLive) => void;
}

function withoutContextItem(live: ChatLive, index: number): ChatLive {
  if (live.pending === null) return live;
  const context = live.pending.context.filter((_, position) => position !== index);
  const pending = { ...live.pending, context };
  return { ...live, pending, question: live.question === null ? null : questionMessageOf(pending, live.question.createdAt) };
}

export async function runChatTurn(turn: ChatTurn): Promise<ChatTurnOutcome> {
  let live = turn.live;
  const step = (next: ChatLive) => {
    live = next;
    turn.onChange(live);
  };
  const stopped = (): ChatTurnOutcome => ({
    kind: 'stopped',
    live:
      !live.started && live.pending !== null
        ? { ...live, answer: null, failure: { kind: 'retry', reason: 'interrupted' } }
        : { ...live, answer: live.started && live.answer !== null ? stoppedAnswerOf(live.answer) : null, failure: null, pending: null },
  });
  const cut = (): ChatTurnOutcome => ({
    kind: 'cut',
    live: { ...live, answer: null, failure: { kind: 'retry', reason: 'network' }, pending: live.started ? null : live.pending },
  });

  let events: AsyncGenerator<ChatStreamEvent>;
  try {
    events = await turn.open();
  } catch (error) {
    if (turn.signal.aborted) return stopped();
    const refusal = chatRefusalOf(error);
    let refused: ChatLive = { ...live, answer: null };
    if (refusal.outcome === 'failure') {
      if (refusal.contextIndex !== undefined) refused = withoutContextItem(refused, refusal.contextIndex);
      refused = { ...refused, failure: refusal.failure };
    }
    return { kind: 'refused', live: refused, refusal, error };
  }

  let ended: 'done' | 'failed' | null = null;
  try {
    for await (const event of events) {
      step(applyChatEvent(live, event, turn.place));
      if (event.type === 'done' || event.type === 'failed') ended = event.type;
    }
  } catch {
    return turn.signal.aborted ? stopped() : cut();
  }
  if (ended !== null) return { kind: ended, live };
  return turn.signal.aborted ? stopped() : cut();
}

export interface ChatSettlement {
  final: (ChatMessageData | null)[] | null;
  live: ChatLive | null;
  rereadProviders: boolean;
  contextGone: boolean;
  session: boolean;
}

export function stoppedAnswerIdOf(outcome: ChatTurnOutcome): string | null {
  if (outcome.kind !== 'stopped' || !outcome.live.started) return null;
  return outcome.live.answer?.id ?? null;
}

export const STOPPED_REREAD_ATTEMPTS = 8;
export const STOPPED_REREAD_MS = 250;

export async function rereadUntilStopped(
  read: () => Promise<ConversationRead | null>,
  answerId: string,
  wait: (ms: number) => Promise<void>,
  alive: () => boolean,
): Promise<boolean> {
  for (let attempt = 0; attempt < STOPPED_REREAD_ATTEMPTS; attempt += 1) {
    if (!alive()) return false;
    let conversation: ConversationRead | null;
    try {
      conversation = await read();
    } catch {
      return false;
    }
    const answer = conversation?.conversation.messages.find((message) => message.id === answerId);
    if (answer === undefined || answer.status !== 'streaming') return true;
    await wait(STOPPED_REREAD_MS);
  }
  return false;
}

export function settlementOf(outcome: ChatTurnOutcome): ChatSettlement {
  const none = { final: null, rereadProviders: false, contextGone: false, session: false };
  if (outcome.kind === 'refused') {
    if (outcome.refusal.outcome === 'failure') return { ...none, live: outcome.live, contextGone: outcome.refusal.contextIndex !== undefined };
    return { ...none, live: null, session: outcome.refusal.outcome === 'session' };
  }
  if (outcome.kind === 'cut') return { ...none, live: outcome.live };
  const final = outcome.live.started ? liveMessagesOf(outcome.live) : null;
  let live: ChatLive | null = null;
  if (outcome.kind === 'failed') live = { question: null, answer: null, started: false, failure: outcome.live.failure, pending: null };
  else if (outcome.kind === 'stopped' && outcome.live.pending !== null) live = outcome.live;
  return { ...none, final, live, rereadProviders: true };
}
