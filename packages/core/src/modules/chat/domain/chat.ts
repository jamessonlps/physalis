import {
  CHAT_DEFAULT_TITLE,
  type AiProviderKind,
  type ChatErrorCode,
  type ChatRetryInput,
  type ChatSendInput,
  type ChatSource,
  type ListSort,
  type ListTasksFilters,
  type Locale,
  CHAT_PREVIEW_MAX,
  ChatContextRef,
  ChatMessageOutput,
  ChatParts,
  ChatRateInput,
  ConversationId,
  ChatMessageId,
  RenameConversationInput,
  type ChatContextItem,
  type ChatFeedback,
  type ChatFeedbackReason,
  type ChatMessageStatus,
  type ChatPart,
  type ChatRole,
  type GoldenCause,
} from '@physalis/contracts';
import { parseOrFail } from '../../../shared/domain/index.ts';

export const CHAT_REF_PREFIX = 'CHAT';
export const CREATE_CONVERSATION_OPERATION = 'create_conversation';
export const RENAME_CONVERSATION_OPERATION = 'rename_conversation';
export const DELETE_CONVERSATION_OPERATION = 'delete_conversation';
export const RATE_CHAT_MESSAGE_OPERATION = 'rate_chat_message';
export const UNRATE_CHAT_MESSAGE_OPERATION = 'unrate_chat_message';

export function formatChatRef(n: number): string {
  return `${CHAT_REF_PREFIX}-${String(n)}`;
}

const TITLE_LIMIT = 48;
const TITLE_MIN_CUT = 24;

export const CHAT_DEFAULT_TITLES: Readonly<Record<Locale, string>> = {
  en: CHAT_DEFAULT_TITLE,
  'pt-BR': 'Nova conversa',
};

export function isDefaultChatTitle(title: string): boolean {
  return Object.values(CHAT_DEFAULT_TITLES).includes(title);
}

export function chatTitleFrom(text: string, locale: Locale): string {
  const line = text.trim().split('\n', 1).join('').trim();
  if (line === '') return CHAT_DEFAULT_TITLES[locale];
  const clean = line.replace(/\s+/g, ' ');
  if (clean.length <= TITLE_LIMIT) return clean;
  const cut = clean.slice(0, TITLE_LIMIT);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > TITLE_MIN_CUT ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function chatPreviewOf(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CHAT_PREVIEW_MAX);
}

export type { GoldenCause } from '@physalis/contracts';

const CAUSE_OF_REASON: Readonly<Record<ChatFeedbackReason, GoldenCause>> = {
  not_found: 'search',
  wrong_source: 'ranking',
  missing_context: 'context',
  wrong_reasoning: 'reasoning',
  outdated: 'outdated',
  other: 'other',
};

export function goldenCauseOf(reason: ChatFeedbackReason | null): GoldenCause {
  return reason === null ? 'other' : CAUSE_OF_REASON[reason];
}

export interface MessageState {
  readonly id: string;
  readonly role: ChatRole;
  readonly status: ChatMessageStatus | null;
}

export function canRetry(messages: readonly MessageState[]): boolean {
  const last = messages.at(-1);
  if (last === undefined) return false;
  return last.role === 'user' || last.status === 'failed';
}

export function leftoverAnswers(messages: readonly MessageState[]): string[] {
  return messages.filter((message) => message.role === 'assistant' && message.status === 'streaming').map((message) => message.id);
}

export interface StoredChatMessage extends MessageState {
  readonly seq: number;
  readonly parts: unknown;
  readonly createdAt: Date;
  readonly provider: string | null;
  readonly model: string | null;
  readonly errorCode: string | null;
}

export function partsOf(message: Pick<StoredChatMessage, 'parts'>): ChatPart[] {
  return ChatParts.parse(message.parts);
}

export function textOf(parts: readonly ChatPart[]): string {
  return parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

export function contextOf(parts: readonly ChatPart[]): ChatContextItem[] {
  return parts.flatMap((part) => (part.type === 'context' ? part.items : []));
}

export function isLocalOnly(parts: readonly ChatPart[]): boolean {
  return parts.some((part) => part.type === 'privacy' && part.localOnly);
}

export function messageOutputOf(message: StoredChatMessage, feedback: ChatFeedback | null): ChatMessageOutput {
  const parts = partsOf(message);
  const base = { id: message.id, role: message.role, status: message.status, markdown: textOf(parts), createdAt: message.createdAt.toISOString(), feedback };
  if (message.role === 'user') return ChatMessageOutput.parse({ ...base, context: contextOf(parts) });
  const toolCalls = parts.flatMap((part) => (part.type === 'tool_call' ? [part.call] : []));
  const citations = parts.flatMap((part) => (part.type === 'citations' ? part.items : []));
  const tasks = parts.flatMap((part) => (part.type === 'tasks' ? part.items : []));
  const unsupported = parts.reduce((sum, part) => (part.type === 'claims' ? sum + part.unsupported : sum), 0);
  const proposal = parts.find((part) => part.type === 'task_proposal');
  const edits = parts.flatMap((part) =>
    part.type === 'task_edit' ? [{ editId: part.editId, taskId: part.taskId, ref: part.ref, title: part.title, changes: part.changes, state: part.state }] : [],
  );
  const docActions = parts.flatMap((part) =>
    part.type === 'doc_action'
      ? [{ actionId: part.actionId, docId: part.docId, ref: part.ref, title: part.title, action: part.action, state: part.state, docState: part.docState }]
      : [],
  );
  const structureActions = parts.flatMap((part) =>
    part.type === 'structure_action'
      ? [
          {
            actionId: part.actionId,
            action: part.action,
            nodeKind: part.nodeKind,
            nodeId: part.nodeId,
            ref: part.ref,
            name: part.name,
            from: part.from,
            to: part.to,
            reordered: part.reordered,
            state: part.state,
            nodeState: part.nodeState,
          },
        ]
      : [],
  );
  const docEdits = parts.flatMap((part) =>
    part.type === 'doc_edit'
      ? [{ editId: part.editId, docId: part.docId, ref: part.ref, title: part.title, docState: part.docState, edit: part.edit, undo: part.undo }]
      : [],
  );
  return ChatMessageOutput.parse({
    ...base,
    toolCalls,
    citations,
    tasks,
    unsupportedClaims: unsupported,
    ...(proposal === undefined ? {} : { proposal: { proposalId: proposal.proposalId, listId: proposal.listId, tasks: proposal.tasks, replaces: proposal.replaces, outcome: null } }),
    ...(edits.length === 0 ? {} : { edits }),
    ...(docActions.length === 0 ? {} : { docActions }),
    ...(structureActions.length === 0 ? {} : { structureActions }),
    ...(docEdits.length === 0 ? {} : { docEdits }),
    ...(message.model === null ? {} : { provider: message.provider, model: message.model }),
    ...(message.errorCode === null ? {} : { errorCode: message.errorCode }),
  });
}

export interface HistoryTurn {
  readonly role: ChatRole;
  readonly text: string;
}

export function historyOf(messages: readonly StoredChatMessage[], maxChars: number, notes: ReadonlyMap<string, string> = new Map()): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  let used = 0;
  for (const message of [...messages].reverse()) {
    const note = notes.get(message.id) ?? '';
    const answered = message.role === 'user' || message.status === 'done' || message.status === 'stopped';
    const text = [answered ? textOf(partsOf(message)) : '', note].filter((piece) => piece !== '').join('\n\n');
    if (text === '') continue;
    if (used + text.length > maxChars) break;
    used += text.length;
    turns.unshift({ role: message.role, text });
  }
  return turns;
}

export function conversationIsLocalOnly(messages: readonly Pick<StoredChatMessage, 'parts'>[]): boolean {
  return messages.some((message) => isLocalOnly(partsOf(message)));
}

export function sameQuestion(parts: readonly ChatPart[], text: string, context: readonly ChatContextRef[]): boolean {
  if (textOf(parts) !== text) return false;
  const key = (items: readonly ChatContextRef[]) => JSON.stringify(items.map((item) => [item.kind, item.id]));
  return key(contextOf(parts)) === key(context);
}

export function parseConversationId(conversationId: string): string {
  return parseOrFail(ConversationId, conversationId, ['conversationId']);
}

export function parseChatMessageId(messageId: string): string {
  return parseOrFail(ChatMessageId, messageId, ['messageId']);
}

export function normalizeRenameConversation(conversationId: string, input: RenameConversationInput): { readonly conversationId: string; readonly title: string } {
  const id = parseConversationId(conversationId);
  return { conversationId: id, title: parseOrFail(RenameConversationInput, input).title };
}

export type NormalizedRating = {
  readonly conversationId: string;
  readonly messageId: string;
  readonly rating: 'up' | 'down';
  readonly reason: ChatFeedbackReason | null;
  readonly note: string | null;
};

export function normalizeRating(conversationId: string, messageId: string, input: ChatRateInput): NormalizedRating {
  const ids = { conversationId: parseConversationId(conversationId), messageId: parseChatMessageId(messageId) };
  const parsed = parseOrFail(ChatRateInput, input);
  return { ...ids, rating: parsed.rating, reason: parsed.reason ?? null, note: parsed.note ?? null };
}

export type StartChatTurnInput =
  | ({ readonly kind: 'send'; readonly providerKind: AiProviderKind } & ChatSendInput)
  | ({ readonly kind: 'retry'; readonly providerKind: AiProviderKind } & ChatRetryInput);

export type StartFirstChatTurnInput = { readonly providerKind: AiProviderKind } & ChatSendInput;

export interface StartedChatTurn {
  readonly kind: 'started';
  readonly conversationId: string;
  readonly userMessage: ChatMessageOutput;
  readonly assistantMessageId: string;
  readonly question: string;
  readonly history: readonly HistoryTurn[];
  readonly contextSources: readonly ChatSource[];
}

export interface ReplayedChatTurn {
  readonly kind: 'replay';
  readonly conversationId: string;
  readonly userMessage: ChatMessageOutput;
  readonly answer: ChatMessageOutput;
}

export type StartChatTurnResult = StartedChatTurn | ReplayedChatTurn;

export interface FinishChatTurnInput {
  readonly status: 'done' | 'stopped' | 'failed';
  readonly parts: readonly ChatPart[];
  readonly usageId: string | null;
  readonly traceId: string | null;
  readonly errorCode: ChatErrorCode | null;
}

export interface ChatSourceOptions {
  readonly hideLocalOnly: boolean;
}

export interface ChatListTasksInput {
  readonly listId: string;
  readonly sort?: ListSort | undefined;
  readonly filters?: Omit<ListTasksFilters, 'filter'> | undefined;
}
