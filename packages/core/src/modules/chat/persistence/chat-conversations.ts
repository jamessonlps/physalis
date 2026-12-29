import {
  CHAT_MESSAGES_PAGE,
  ChatConversationOutput,
  ChatConversationSummary,
  ChatFeedback,
  CreateConversationInput,
  DeleteConversationResponse,
  forbidden,
  GetConversationInput,
  ListConversationsInput,
  ListConversationsOutput,
  Locale,
  notFound,
  type ChatMessageOutput,
  type ExecutionContext,
  type ExecutionContextInput,
  type RenameConversationInput,
} from '@physalis/contracts';
import { actors, attachments, chatConversations, chatMessages, chatRatings, items, users, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CHAT_DEFAULT_TITLES,
  chatPreviewOf,
  CHAT_REF_PREFIX,
  CREATE_CONVERSATION_OPERATION,
  DELETE_CONVERSATION_OPERATION,
  formatChatRef,
  messageOutputOf,
  normalizeRenameConversation,
  parseConversationId,
  partsOf,
  RENAME_CONVERSATION_OPERATION,
  textOf,
  type StoredChatMessage,
} from '../domain/chat.ts';
import { lockFilesInOrder, markFilesDeletedIfUnlinked } from '../../files/index.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { decodeCursor, encodeCursor } from '../../../shared/domain/index.ts';
import { ChatConversationCursorKey, ChatMessageCursorKey } from '../domain/cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { storedDocActions, storedDocEdits, storedEdits, withStoredDocActions, withStoredDocEdits, withStoredEdits, withStoredStructureActions } from './chat-edit-states.ts';
import { storedStructureActions } from './chat-structure-reads.ts';
import { hideTrashedTaskSources } from './chat-trashed-sources.ts';
import { proposalOutcomes } from './chat-proposal-outcomes.ts';
import { downloadableFileIds } from '../../files/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { allocateRefNumber } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const ProfileRow = z.object({ timeZone: z.string().min(1), locale: Locale });

export async function profilePreferences(tx: Transaction, ctx: ExecutionContext): Promise<{ readonly timeZone: string; readonly locale: Locale }> {
  const [row] = await tx
    .select({ timeZone: users.timezone, locale: users.locale })
    .from(actors)
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId)));
  return ProfileRow.parse(row);
}

export async function assertChatPerson(tx: Transaction, ctx: ExecutionContext): Promise<void> {
  if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
}

const ConversationRow = z.object({
  title: z.string(),
  authorActorId: z.uuid(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  createdAt: z.date(),
  lastMessageAt: z.date().nullable(),
});
export type ConversationRow = z.infer<typeof ConversationRow>;

export async function lockConversation(tx: Transaction, ctx: ExecutionContext, conversationId: string, lock = true): Promise<ConversationRow> {
  const query = tx
    .select({
      title: items.title,
      authorActorId: items.authorActorId,
      provider: chatConversations.provider,
      model: chatConversations.model,
      createdAt: chatConversations.createdAt,
      lastMessageAt: chatConversations.lastMessageAt,
    })
    .from(chatConversations)
    .innerJoin(items, and(eq(items.workspaceId, chatConversations.workspaceId), eq(items.id, chatConversations.itemId)))
    .where(and(eq(chatConversations.workspaceId, ctx.workspaceId), eq(chatConversations.itemId, conversationId), isNull(items.deletedAt)));
  const [row] = lock ? await query.for('update', { of: chatConversations }) : await query;
  if (row === undefined) throw new DomainFailure(notFound('conversation'));
  const conversation = ConversationRow.parse(row);
  if (conversation.authorActorId !== ctx.actorId) throw new DomainFailure(notFound('conversation'));
  return conversation;
}

export const MESSAGE_COLUMNS = {
  id: chatMessages.id,
  seq: chatMessages.seq,
  role: chatMessages.role,
  status: chatMessages.status,
  parts: chatMessages.parts,
  createdAt: chatMessages.createdAt,
  provider: chatMessages.provider,
  model: chatMessages.model,
  errorCode: chatMessages.errorCode,
};

export const StoredMessage = z.object({
  id: z.uuid(),
  seq: z.int(),
  role: z.enum(['user', 'assistant']),
  status: z.enum(['streaming', 'done', 'stopped', 'failed']).nullable(),
  parts: z.unknown(),
  createdAt: z.date(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  errorCode: z.string().nullable(),
});

export async function readMessages(tx: Transaction, workspaceId: string, conversationId: string, options: { readonly before?: number; readonly limit?: number } = {}): Promise<StoredChatMessage[]> {
  const where = and(
    eq(chatMessages.workspaceId, workspaceId),
    eq(chatMessages.conversationItemId, conversationId),
    options.before === undefined ? undefined : lt(chatMessages.seq, options.before),
  );
  const rows =
    options.limit === undefined
      ? await tx.select(MESSAGE_COLUMNS).from(chatMessages).where(where).orderBy(asc(chatMessages.seq))
      : (await tx.select(MESSAGE_COLUMNS).from(chatMessages).where(where).orderBy(sql`${chatMessages.seq} desc`).limit(options.limit)).reverse();
  return rows.map((row) => StoredMessage.parse(row));
}

async function feedbackOf(tx: Transaction, ctx: ExecutionContext, messageIds: readonly string[]): Promise<Map<string, ChatFeedback>> {
  if (messageIds.length === 0) return new Map();
  const rows = await tx
    .select({ messageId: chatRatings.messageId, rating: chatRatings.rating, reason: chatRatings.reason, note: chatRatings.note })
    .from(chatRatings)
    .where(and(eq(chatRatings.workspaceId, ctx.workspaceId), eq(chatRatings.actorId, ctx.actorId), inArray(chatRatings.messageId, [...messageIds])));
  return new Map(rows.map((row) => [row.messageId, ChatFeedback.parse({ rating: row.rating, reason: row.reason, note: row.note })]));
}

export async function messageOutputs(tx: Transaction, ctx: ExecutionContext, messages: readonly StoredChatMessage[]): Promise<ChatMessageOutput[]> {
  const feedback = await feedbackOf(
    tx,
    ctx,
    messages.filter((message) => message.role === 'assistant').map((message) => message.id),
  );
  const read = messages.map((message) => messageOutputOf(message, feedback.get(message.id) ?? null));
  const outcomes = await proposalOutcomes(tx, ctx.workspaceId, read);
  const withOutcomes = read.map((output) => (output.proposal === undefined ? output : { ...output, proposal: { ...output.proposal, outcome: outcomes.get(output.proposal.proposalId) ?? null } }));
  const answerIds = messages.filter((message) => message.role === 'assistant').map((message) => message.id);
  const withEdits = withStoredDocEdits(
    withStoredStructureActions(
      withStoredDocActions(withStoredEdits(withOutcomes, await storedEdits(tx, ctx.workspaceId, answerIds)), await storedDocActions(tx, ctx.workspaceId, answerIds)),
      await storedStructureActions(tx, ctx.workspaceId, answerIds),
    ),
    await storedDocEdits(tx, ctx.workspaceId, answerIds),
  );
  const outputs = await hideTrashedTaskSources(tx, ctx.workspaceId, withEdits);
  const cited = outputs.flatMap((output) => (output.citations ?? []).flatMap((citation) => (citation.fileId === null ? [] : [citation.fileId])));
  const downloadable = await downloadableFileIds(tx, ctx, cited);
  return outputs.map((output) =>
    output.citations === undefined
      ? output
      : { ...output, citations: output.citations.map((citation) => (citation.fileId === null || downloadable.has(citation.fileId) ? citation : { ...citation, fileId: null })) },
  );
}

const MICROSECONDS = (column: unknown) => sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const SORT_AT = sql`coalesce(${chatConversations.lastMessageAt}, ${chatConversations.createdAt})`;

const SummaryRow = z.object({ id: z.uuid(), title: z.string(), at: z.date(), atRaw: z.string(), parts: z.unknown() });

function summaryOf(row: z.infer<typeof SummaryRow>): ChatConversationSummary {
  const preview = row.parts === null ? '' : chatPreviewOf(textOf(partsOf({ parts: row.parts })));
  return ChatConversationSummary.parse({ id: row.id, title: row.title, updatedAt: row.at.toISOString(), preview });
}

const LAST_PARTS = sql`(select m.parts from chat_messages m where m.workspace_id = ${chatConversations.workspaceId} and m.conversation_item_id = ${chatConversations.itemId} order by m.seq desc limit 1)`;

async function readSummary(tx: Transaction, workspaceId: string, conversationId: string): Promise<ChatConversationSummary> {
  const [row] = await tx
    .select({ id: chatConversations.itemId, title: items.title, at: sql<Date>`${SORT_AT}`.mapWith(chatConversations.createdAt), atRaw: MICROSECONDS(SORT_AT), parts: LAST_PARTS })
    .from(chatConversations)
    .innerJoin(items, and(eq(items.workspaceId, chatConversations.workspaceId), eq(items.id, chatConversations.itemId)))
    .where(and(eq(chatConversations.workspaceId, workspaceId), eq(chatConversations.itemId, conversationId)));
  return summaryOf(SummaryRow.parse(row));
}

const listHash = (ctx: ExecutionContext) => `chat:${ctx.workspaceId}:${ctx.actorId}`;

export function listConversations(db: Database, context: ExecutionContextInput, input: ListConversationsInput): Promise<ListConversationsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatConversationList, spanAttributes(ctx, FEATURES.chat), async () => {
    const request = parseOrFail(ListConversationsInput, input);
    const after = request.cursor === undefined || request.cursor === null ? null : decodeCursor(request.cursor, listHash(ctx), ChatConversationCursorKey);
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      const rows = await tx
        .select({ id: chatConversations.itemId, title: items.title, at: sql<Date>`${SORT_AT}`.mapWith(chatConversations.createdAt), atRaw: MICROSECONDS(SORT_AT), parts: LAST_PARTS })
        .from(chatConversations)
        .innerJoin(items, and(eq(items.workspaceId, chatConversations.workspaceId), eq(items.id, chatConversations.itemId)))
        .where(
          and(
            eq(chatConversations.workspaceId, ctx.workspaceId),
            eq(items.authorActorId, ctx.actorId),
            isNull(items.deletedAt),
            sql`exists (select 1 from chat_messages m where m.workspace_id = ${chatConversations.workspaceId} and m.conversation_item_id = ${chatConversations.itemId})`,
            after === null ? undefined : sql`(${SORT_AT}, ${chatConversations.itemId}) < (${after.t}::timestamptz, ${after.id}::uuid)`,
          ),
        )
        .orderBy(sql`${SORT_AT} desc`, sql`${chatConversations.itemId} desc`)
        .limit(request.limit + 1);
      const page = rows.slice(0, request.limit).map((row) => SummaryRow.parse(row));
      const last = page.at(-1);
      const nextCursor = rows.length > request.limit && last !== undefined ? encodeCursor(listHash(ctx), { t: last.atRaw, id: last.id }) : null;
      return ListConversationsOutput.parse({ items: page.map(summaryOf), nextCursor });
    });
  });
}

export function createConversationOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateConversationInput,
  idempotencyKey: string,
): Promise<{ response: ChatConversationSummary; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatConversationCreate,
      operation: CREATE_CONVERSATION_OPERATION,
      normalize: () => parseOrFail(CreateConversationInput, input),
      responseSchema: ChatConversationSummary,
      run: async (tx, ctx, request) => {
        const title = request.title ?? CHAT_DEFAULT_TITLES[(await profilePreferences(tx, ctx)).locale];
        return createConversationRow(tx, ctx, title);
      },
    },
    FEATURES.chat,
  );
}

export async function createConversationRow(tx: Transaction, ctx: ExecutionContext, title: string): Promise<ChatConversationSummary> {
  const ref = formatChatRef(await allocateRefNumber(tx, ctx.workspaceId, CHAT_REF_PREFIX));
  const [item] = await tx
    .insert(items)
    .values({ workspaceId: ctx.workspaceId, type: 'chat', title, ref, revision: 1, authorActorId: ctx.actorId })
    .returning({ id: items.id });
  const id = z.uuid().parse(item?.id);
  await tx.insert(chatConversations).values({ itemId: id, workspaceId: ctx.workspaceId });
  return readSummary(tx, ctx.workspaceId, id);
}

export function getConversation(db: Database, context: ExecutionContextInput, conversationId: string, input: GetConversationInput): Promise<ChatConversationOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatConversationRead, spanAttributes(ctx, FEATURES.chat), async () => {
    const id = parseConversationId(conversationId);
    const request = parseOrFail(GetConversationInput, input);
    const before = request.before === undefined || request.before === null ? undefined : decodeCursor(request.before, `chat:${id}`, ChatMessageCursorKey).s;
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      const conversation = await lockConversation(tx, ctx, id, false);
      const messages = await readMessages(tx, ctx.workspaceId, id, { ...(before === undefined ? {} : { before }), limit: CHAT_MESSAGES_PAGE });
      const first = messages[0];
      const earlier = first === undefined || first.seq === 1 ? null : encodeCursor(`chat:${id}`, { s: first.seq });
      return ChatConversationOutput.parse({
        id,
        title: conversation.title,
        selection: conversation.provider === null || conversation.model === null ? null : { provider: conversation.provider, model: conversation.model },
        messages: await messageOutputs(tx, ctx, messages),
        earlierCursor: earlier,
      });
    });
  });
}

export function renameConversationOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  input: RenameConversationInput,
  idempotencyKey: string,
): Promise<{ response: ChatConversationSummary; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatConversationRename,
      operation: RENAME_CONVERSATION_OPERATION,
      normalize: () => normalizeRenameConversation(conversationId, input),
      responseSchema: ChatConversationSummary,
      run: async (tx, ctx, request) => {
        await lockConversation(tx, ctx, request.conversationId);
        await tx
          .update(items)
          .set({ title: request.title, updatedAt: sql`now()` })
          .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, request.conversationId)));
        return readSummary(tx, ctx.workspaceId, request.conversationId);
      },
    },
    FEATURES.chat,
  );
}

export function deleteConversationOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  idempotencyKey: string,
): Promise<{ response: DeleteConversationResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatConversationDelete,
      operation: DELETE_CONVERSATION_OPERATION,
      normalize: () => ({ conversationId: parseConversationId(conversationId) }),
      responseSchema: DeleteConversationResponse,
      run: async (tx, ctx, request) => {
        await lockConversation(tx, ctx, request.conversationId);
        const linked = await tx
          .select({ fileId: attachments.fileItemId })
          .from(attachments)
          .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.ownerItemId, request.conversationId), isNull(attachments.deletedAt)));
        const fileIds = [...new Set(linked.map((link) => link.fileId))];
        if (fileIds.length > 0) {
          await lockFilesInOrder(tx, ctx.workspaceId, fileIds);
          await tx
            .update(attachments)
            .set({ deletedAt: sql`clock_timestamp()` })
            .where(and(eq(attachments.workspaceId, ctx.workspaceId), eq(attachments.ownerItemId, request.conversationId), isNull(attachments.deletedAt)));
          await markFilesDeletedIfUnlinked(tx, ctx.workspaceId, fileIds);
        }
        await tx
          .update(items)
          .set({ deletedAt: sql`now()` })
          .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, request.conversationId)));
        return DeleteConversationResponse.parse({ id: request.conversationId });
      },
    },
    FEATURES.chat,
  );
}
