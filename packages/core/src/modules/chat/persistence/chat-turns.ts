import {
  CHAT_HISTORY_CHARS_MAX,
  ChatMessageOutput,
  ChatParts,
  ChatRetryInput,
  ChatSendInput,
  conflict,
  type ParsedChatSendInput,
  validation,
  type AiProviderKind,
  type ChatContextRef,
  type ChatPart,
  type ChatSource,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { chatConversations, chatMessages, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  canRetry,
  chatTitleFrom,
  contextOf,
  conversationIsLocalOnly,
  historyOf,
  isDefaultChatTitle,
  leftoverAnswers,
  parseConversationId,
  parseChatMessageId,
  partsOf,
  sameQuestion,
  textOf,
  type FinishChatTurnInput,
  type ReplayedChatTurn,
  type StartChatTurnInput,
  type StartChatTurnResult,
  type StartFirstChatTurnInput,
  type StoredChatMessage,
} from '../domain/chat.ts';
import { contextItemOf } from '../domain/chat-sources.ts';
import { proposalOfParts, withoutReplacement } from '../domain/chat-proposals.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { assertChatPerson, createConversationRow, lockConversation, MESSAGE_COLUMNS, messageOutputs, profilePreferences, readMessages, StoredMessage } from './chat-conversations.ts';
import { docActionNotes, docEditNotes, editNotes, storedDocActions, storedDocEdits, storedEdits, structureActionNotes } from './chat-edit-states.ts';
import { storedStructureActions } from './chat-structure-reads.ts';
import { proposalNotes } from './chat-proposal-outcomes.ts';
import { supersedeReplacedProposal } from './chat-proposals.ts';
import { loadChatSources } from './chat-sources.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const taken = (path: string) => new DomainFailure(validation([{ path: [path], code: 'message_id_taken' }]));

async function closeLeftovers(tx: Transaction, workspaceId: string, conversationId: string, messages: StoredChatMessage[], stopping: string | null): Promise<StoredChatMessage[]> {
  const leftovers = leftoverAnswers(messages);
  if (leftovers.length === 0) return messages;
  if (stopping === null) {
    await tx
      .update(chatMessages)
      .set({ status: 'failed', errorCode: 'interrupted' })
      .where(and(eq(chatMessages.workspaceId, workspaceId), eq(chatMessages.conversationItemId, conversationId), inArray(chatMessages.id, leftovers)));
  }
  return messages.map((message): StoredChatMessage => {
    if (!leftovers.includes(message.id)) return message;
    return message.id === stopping ? { ...message, status: 'stopped' } : { ...message, status: 'failed', errorCode: 'interrupted' };
  });
}

function answerAfter(messages: readonly StoredChatMessage[], question: StoredChatMessage): StoredChatMessage | undefined {
  const later = messages.filter((message) => message.seq > question.seq);
  const next = later.findIndex((message) => message.role === 'user');
  return (next < 0 ? later : later.slice(0, next)).findLast((message) => message.role === 'assistant');
}

async function replay(tx: Transaction, ctx: ExecutionContext, conversationId: string, question: StoredChatMessage, answer: StoredChatMessage): Promise<ReplayedChatTurn> {
  const [userMessage, answerMessage] = await messageOutputs(tx, ctx, [question, answer]);
  return { kind: 'replay', conversationId, userMessage: ChatMessageOutput.parse(userMessage), answer: ChatMessageOutput.parse(answerMessage) };
}

async function insertMessage(tx: Transaction, values: typeof chatMessages.$inferInsert, path: string): Promise<StoredChatMessage> {
  const [row] = await tx.insert(chatMessages).values(values).onConflictDoNothing().returning(MESSAGE_COLUMNS);
  if (row === undefined) throw taken(path);
  return StoredMessage.parse(row);
}

async function resolveContext(tx: Transaction, ctx: ExecutionContext, refs: readonly ChatContextRef[], question: string, strict: boolean): Promise<ChatSource[]> {
  const sources = await loadChatSources(tx, ctx, refs, { hideLocalOnly: false, query: question, detail: 'full' });
  const missing = sources.findIndex((source) => source === null);
  if (strict && missing >= 0) throw new DomainFailure(validation([{ path: ['context', missing], code: 'context_not_found' }]));
  return sources.filter((source): source is ChatSource => source !== null);
}

function assertCloudAllowed(providerKind: AiProviderKind, sources: readonly ChatSource[], messages: readonly StoredChatMessage[]): void {
  if (providerKind === 'cloud' && (sources.some((source) => source.localOnly) || conversationIsLocalOnly(messages))) {
    throw new DomainFailure(conflict('ai_policy_local_only'));
  }
}

function questionParts(text: string, sources: readonly ChatSource[]): ChatPart[] {
  return [
    { type: 'text', text },
    { type: 'context', items: sources.map(contextItemOf) },
    ...(sources.some((source) => source.localOnly) ? [{ type: 'privacy' as const, localOnly: true }] : []),
  ];
}

type SendRequest = Extract<StartChatTurnInput, { readonly kind: 'send' }>;
type RetryRequest = Extract<StartChatTurnInput, { readonly kind: 'retry' }>;

function parseRequest(input: StartChatTurnInput): SendRequest | RetryRequest {
  const { kind, providerKind, ...body } = input;
  return kind === 'send' ? { kind, providerKind, ...parseOrFail(ChatSendInput, body) } : { kind, providerKind, ...parseOrFail(ChatRetryInput, body) };
}

type FreshTurn =
  | { readonly kind: 'send'; readonly request: SendRequest; readonly title: string; readonly messages: StoredChatMessage[]; readonly sources: ChatSource[] }
  | { readonly kind: 'retry'; readonly request: RetryRequest; readonly asked: StoredChatMessage; readonly messages: StoredChatMessage[]; readonly sources: ChatSource[] };

async function prepareTurn(tx: Transaction, ctx: ExecutionContext, id: string, request: SendRequest | RetryRequest, stopping: string | null): Promise<ReplayedChatTurn | FreshTurn> {
  await assertChatPerson(tx, ctx);
  const conversation = await lockConversation(tx, ctx, id);
  const stored = await readMessages(tx, ctx.workspaceId, id);
  if (request.kind === 'send') {
    const known = stored.find((message) => message.id === request.messageId);
    if (known !== undefined) {
      const answer = known.role === 'user' && sameQuestion(partsOf(known), request.text, request.context) ? answerAfter(stored, known) : undefined;
      if (answer === undefined) throw taken('messageId');
      return replay(tx, ctx, id, known, answer);
    }
  } else {
    const known = stored.find((message) => message.id === request.answerId);
    if (known !== undefined) {
      const same = known.role === 'assistant' && known.provider === request.provider && known.model === request.model;
      const asked = same ? stored.findLast((message) => message.role === 'user' && message.seq < known.seq) : undefined;
      if (asked === undefined) throw taken('answerId');
      return replay(tx, ctx, id, asked, known);
    }
  }
  const messages = await closeLeftovers(tx, ctx.workspaceId, id, stored, stopping);
  if (request.kind === 'send') {
    const sources = await resolveContext(tx, ctx, request.context, request.text, true);
    assertCloudAllowed(request.providerKind, sources, messages);
    return { kind: 'send', request, title: conversation.title, messages, sources };
  }
  const asked = messages.findLast((message) => message.role === 'user');
  if (asked === undefined || !canRetry(messages)) throw new DomainFailure(validation([{ path: ['answerId'], code: 'nothing_to_retry' }]));
  const sources = await resolveContext(
    tx,
    ctx,
    contextOf(partsOf(asked)).map((item) => ({ kind: item.kind, id: item.id })),
    textOf(partsOf(asked)),
    false,
  );
  assertCloudAllowed(request.providerKind, sources, messages);
  return { kind: 'retry', request, asked, messages, sources };
}

async function historyWithNotes(tx: Transaction, workspaceId: string, earlier: readonly StoredChatMessage[]): Promise<ReturnType<typeof historyOf>> {
  const answers = earlier.filter((message) => message.role === 'assistant').map((message) => message.id);
  const edits = editNotes(await storedEdits(tx, workspaceId, answers));
  const actions = docActionNotes(await storedDocActions(tx, workspaceId, answers));
  const structure = structureActionNotes(await storedStructureActions(tx, workspaceId, answers));
  const docEdits = docEditNotes(await storedDocEdits(tx, workspaceId, answers));
  const proposals = await proposalNotes(tx, workspaceId, earlier);
  const notes = new Map<string, string>();
  for (const id of answers) {
    const note = [proposals.get(id), edits.get(id), actions.get(id), structure.get(id), docEdits.get(id)].filter((piece) => piece !== undefined && piece !== '').join('\n');
    if (note !== '') notes.set(id, note);
  }
  return historyOf(earlier, CHAT_HISTORY_CHARS_MAX, notes);
}

export function startChatTurn(db: Database, context: ExecutionContextInput, conversationId: string, input: StartChatTurnInput): Promise<StartChatTurnResult> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatTurnStart, spanAttributes(ctx, FEATURES.chat), async (span) => {
    const id = parseConversationId(conversationId);
    const request = parseRequest(input);
    const result = await inTransaction(db, async (tx): Promise<StartChatTurnResult> => {
      const prepared = await prepareTurn(tx, ctx, id, request, null);
      if (prepared.kind === 'replay') return prepared;
      const { messages, sources } = prepared;
      let question: StoredChatMessage;
      let questionText: string;
      let assistantId: string;
      let seq = (messages.at(-1)?.seq ?? 0) + 1;
      if (prepared.kind === 'send') {
        const send = prepared.request;
        question = await insertMessage(
          tx,
          { id: send.messageId, workspaceId: ctx.workspaceId, conversationItemId: id, seq, role: 'user', authorActorId: ctx.actorId, parts: questionParts(send.text, sources) },
          'messageId',
        );
        questionText = send.text;
        seq += 1;
        assistantId = randomUUID();
        if (isDefaultChatTitle(prepared.title) && !messages.some((message) => message.role === 'user')) {
          const { locale } = await profilePreferences(tx, ctx);
          await tx.update(items).set({ title: chatTitleFrom(send.text, locale) }).where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, id)));
        }
      } else {
        question = prepared.asked;
        questionText = textOf(partsOf(question));
        assistantId = prepared.request.answerId;
      }
      await insertMessage(
        tx,
        { id: assistantId, workspaceId: ctx.workspaceId, conversationItemId: id, seq, role: 'assistant', parts: [], status: 'streaming', provider: request.provider, model: request.model },
        request.kind === 'send' ? 'messageId' : 'answerId',
      );
      await tx
        .update(chatConversations)
        .set({ provider: request.provider, model: request.model, lastMessageAt: sql`now()` })
        .where(and(eq(chatConversations.workspaceId, ctx.workspaceId), eq(chatConversations.itemId, id)));
      const [userMessage] = await messageOutputs(tx, ctx, [question]);
      return {
        kind: 'started',
        conversationId: id,
        userMessage: ChatMessageOutput.parse(userMessage),
        assistantMessageId: assistantId,
        question: questionText,
        history: await historyWithNotes(tx, ctx.workspaceId, messages.filter((message) => message.seq < question.seq)),
        contextSources: sources,
      };
    });
    span.setAttribute(ATTRIBUTES.chatOutcome, result.kind === 'replay' ? 'replayed' : 'started');
    if (result.kind === 'started') span.setAttribute(ATTRIBUTES.chatSourceCount, result.contextSources.length);
    return result;
  });
}

async function replayFirst(tx: Transaction, ctx: ExecutionContext, send: SendFirstRequest): Promise<ReplayedChatTurn | null> {
  const [known] = await tx
    .select({ workspaceId: chatMessages.workspaceId, conversationId: chatMessages.conversationItemId, seq: chatMessages.seq, role: chatMessages.role })
    .from(chatMessages)
    .where(eq(chatMessages.id, send.messageId))
    .limit(1);
  if (known === undefined) return null;
  if (known.workspaceId !== ctx.workspaceId || known.seq !== 1 || known.role !== 'user') throw taken('messageId');
  const [owner] = await tx
    .select({ authorActorId: items.authorActorId })
    .from(items)
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, known.conversationId), isNull(items.deletedAt)));
  if (owner?.authorActorId !== ctx.actorId) throw taken('messageId');
  await lockConversation(tx, ctx, known.conversationId);
  const stored = await readMessages(tx, ctx.workspaceId, known.conversationId);
  const question = stored.find((message) => message.id === send.messageId);
  const answer = question !== undefined && sameQuestion(partsOf(question), send.text, send.context) ? answerAfter(stored, question) : undefined;
  if (question === undefined || answer === undefined) throw taken('messageId');
  return replay(tx, ctx, known.conversationId, question, answer);
}

type SendFirstRequest = { readonly providerKind: AiProviderKind } & ParsedChatSendInput;

export function startFirstChatTurn(db: Database, context: ExecutionContextInput, input: StartFirstChatTurnInput): Promise<StartChatTurnResult> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatTurnStart, spanAttributes(ctx, FEATURES.chat), async (span) => {
    const { providerKind, ...body } = input;
    const send: SendFirstRequest = { providerKind, ...parseOrFail(ChatSendInput, body) };
    const result = await inTransaction(db, async (tx): Promise<StartChatTurnResult> => {
      await assertChatPerson(tx, ctx);
      const replayed = await replayFirst(tx, ctx, send);
      if (replayed !== null) return replayed;
      const sources = await resolveContext(tx, ctx, send.context, send.text, true);
      assertCloudAllowed(send.providerKind, sources, []);
      const { locale } = await profilePreferences(tx, ctx);
      const conversation = await createConversationRow(tx, ctx, chatTitleFrom(send.text, locale));
      const id = conversation.id;
      const question = await insertMessage(
        tx,
        { id: send.messageId, workspaceId: ctx.workspaceId, conversationItemId: id, seq: 1, role: 'user', authorActorId: ctx.actorId, parts: questionParts(send.text, sources) },
        'messageId',
      );
      const assistantId = randomUUID();
      await insertMessage(
        tx,
        { id: assistantId, workspaceId: ctx.workspaceId, conversationItemId: id, seq: 2, role: 'assistant', parts: [], status: 'streaming', provider: send.provider, model: send.model },
        'messageId',
      );
      await tx
        .update(chatConversations)
        .set({ provider: send.provider, model: send.model, lastMessageAt: sql`now()` })
        .where(and(eq(chatConversations.workspaceId, ctx.workspaceId), eq(chatConversations.itemId, id)));
      const [userMessage] = await messageOutputs(tx, ctx, [question]);
      return {
        kind: 'started',
        conversationId: id,
        userMessage: ChatMessageOutput.parse(userMessage),
        assistantMessageId: assistantId,
        question: send.text,
        history: [],
        contextSources: sources,
      };
    });
    span.setAttribute(ATTRIBUTES.chatOutcome, result.kind === 'replay' ? 'replayed' : 'started');
    if (result.kind === 'started') span.setAttribute(ATTRIBUTES.chatSourceCount, result.contextSources.length);
    return result;
  });
}

export function checkChatTurn(db: Database, context: ExecutionContextInput, conversationId: string, input: StartChatTurnInput, runningAnswerId: string): Promise<'start' | 'replay'> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatTurnCheck, spanAttributes(ctx, FEATURES.chat), async (span) => {
    const id = parseConversationId(conversationId);
    const running = parseChatMessageId(runningAnswerId);
    const request = parseRequest(input);
    const outcome = await inTransaction(db, async (tx): Promise<'start' | 'replay'> => {
      const prepared = await prepareTurn(tx, ctx, id, request, running);
      if (prepared.kind === 'replay') return 'replay';
      const path = prepared.kind === 'send' ? 'messageId' : 'answerId';
      const messageId = prepared.kind === 'send' ? prepared.request.messageId : prepared.request.answerId;
      const [used] = await tx.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.id, messageId)).limit(1);
      if (used !== undefined) throw taken(path);
      return 'start';
    });
    span.setAttribute(ATTRIBUTES.chatOutcome, outcome === 'replay' ? 'replayed' : 'checked');
    return outcome;
  });
}

export function finishChatTurn(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  answerId: string,
  input: FinishChatTurnInput,
): Promise<{ readonly changed: boolean; readonly message: ChatMessageOutput }> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatTurnFinish, spanAttributes(ctx, FEATURES.chat), async (span) => {
    const id = parseConversationId(conversationId);
    const messageId = parseChatMessageId(answerId);
    const parts = ChatParts.parse(input.parts);
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, id);
      const updated = await tx
        .update(chatMessages)
        .set({
          parts,
          status: input.status,
          usageId: input.usageId,
          traceId: input.traceId,
          errorCode: input.errorCode,
        })
        .where(
          and(
            eq(chatMessages.workspaceId, ctx.workspaceId),
            eq(chatMessages.conversationItemId, id),
            eq(chatMessages.id, messageId),
            eq(chatMessages.role, 'assistant'),
            eq(chatMessages.status, 'streaming'),
          ),
        )
        .returning({ id: chatMessages.id });
      const changed = updated.length > 0;
      if (changed) {
        await tx
          .update(chatConversations)
          .set({ lastMessageAt: sql`now()` })
          .where(and(eq(chatConversations.workspaceId, ctx.workspaceId), eq(chatConversations.itemId, id)));
        const replaces = proposalOfParts(parts)?.replaces ?? null;
        if (replaces !== null && !(await supersedeReplacedProposal(tx, ctx, id, messageId, replaces))) {
          await tx
            .update(chatMessages)
            .set({ parts: withoutReplacement(parts) })
            .where(and(eq(chatMessages.workspaceId, ctx.workspaceId), eq(chatMessages.id, messageId)));
        }
      }
      const message = (await readMessages(tx, ctx.workspaceId, id)).find((row) => row.id === messageId && row.role === 'assistant');
      if (message === undefined) throw new DomainFailure({ kind: 'not_found', resource: 'chat_message' });
      span.setAttribute(ATTRIBUTES.chatOutcome, changed ? input.status : 'unchanged');
      const [output] = await messageOutputs(tx, ctx, [message]);
      return { changed, message: ChatMessageOutput.parse(output) };
    });
  });
}
