import {
  ChatMessageId,
  ChatStructureActionId,
  ChatUndoStructureActionResponse,
  CHAT_EDIT_CHANGED_AFTER,
  ConversationId,
  DocLocation,
  DocRef,
  forbidden,
  notFound,
  validation,
  type DomainResource,
  type ExecutionContext,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, chatMessages, chatStructureActions, docs, folders, items, lists, spaces, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assertBrainAbility } from '../../ai/index.ts';
import {
  ChatStructureActionResult,
  ChatStructureRequest,
  CHAT_STRUCTURE_ACTION_OPERATION,
  containerOf,
  createsContainer,
  refusalAsChangedAfter,
  STRUCTURE_ACTION_NODE,
  StoredPlace,
  stillWhereLeft,
  UNDO_CHAT_STRUCTURE_ACTION_OPERATION,
  type ParsedChatStructureRequest,
} from '../domain/chat-structure-actions.ts';
import type { ChatEditOptions, ChatEditTarget } from '../domain/chat-edit-texts.ts';
import { moveBackInTransaction, locateDocMove, moveDocInTransaction, MOVE_DOC_OPERATION, normalizeAgentMoveDocInput } from '../../docs/index.ts';
import {
  archiveCreatedContainerInTransaction,
  assertNoLocalOnlyNeighbor,
  CREATE_FOLDER_OPERATION,
  CREATE_LIST_OPERATION,
  createFolderInTransaction,
  createListInTransaction,
  locateFolderCreate,
  locateFolderMove,
  locateListCreate,
  locateListMove,
  locateSpaceReorder,
  locationInScope,
  MOVE_FOLDER_OPERATION,
  MOVE_LIST_OPERATION,
  moveActivity,
  moveFolderInTransaction,
  moveListInTransaction,
  normalizeAgentMoveFolderInput,
  normalizeAgentMoveListInput,
  normalizeAgentReorderSpaceInput,
  normalizeCreateFolderInput,
  normalizeCreateListInput,
  REORDER_SPACE_OPERATION,
  reorderSpaceInTransaction,
  type MoveChains,
  type MoveSnapshot,
  type NamedPlace,
  type StructureMoveOutcome,
} from '../../hierarchy/index.ts';
import { DomainFailure, parseOrFail, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import {
  docInScope,
  executeIdempotentWrite,
  FEATURES,
  lockWorkspaceStructure,
  personWrite,
  resolveIndexingQueue,
  type IndexingQueue,
  type IndexingSource,
  type Transaction,
  type WriteEffect,
} from '../../../shared/persistence/index.ts';
import { assertChatPerson, lockConversation } from './chat-conversations.ts';
import { cardOf, NodeState, nodeIdOf, nodeIdsOf, readNodesNow, STORED_COLUMNS, StoredRow } from './chat-structure-reads.ts';
import { assertStreamingAnswer, ensureBrainActor } from './chat-edits.ts';

const Target = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, seq: z.int().min(1).max(10) });
const IdRow = z.object({ id: z.uuid() });
const NameRow = z.object({ name: z.string().min(1) });
const PolicyRow = z.object({ id: z.uuid(), localOnly: z.boolean() });

interface Unchanged {
  readonly nodeKind: 'folder' | 'list' | 'doc' | 'space';
  readonly nodeId: string;
  readonly activity: null;
}

interface Applied {
  readonly nodeKind: 'folder' | 'list' | 'doc' | 'space';
  readonly nodeId: string;
  readonly activity: { readonly operation: string; readonly itemId: string | null; readonly before: unknown; readonly after: unknown };
  readonly before: StoredPlace | null;
  readonly after: StoredPlace;
}

function placeOf(kind: Applied['nodeKind'], snapshot: MoveSnapshot): StoredPlace {
  const value = z.record(z.string(), z.unknown()).parse(snapshot);
  const id = z.uuid().parse(value['id']);
  const position = z.string().parse(value['position']);
  switch (kind) {
    case 'space':
      return { container: null, spaceId: id, position };
    case 'folder':
      return { container: containerOf(z.uuid().parse(value['spaceId']), z.uuid().nullable().parse(value['parentFolderId'])), spaceId: z.uuid().parse(value['spaceId']), position };
    case 'list':
      return { container: containerOf(z.uuid().parse(value['spaceId']), z.uuid().nullable().parse(value['folderId'])), spaceId: z.uuid().parse(value['spaceId']), position };
    case 'doc': {
      const location = z.object({ kind: z.enum(['space', 'folder', 'list']), id: z.uuid() }).parse(value['location']);
      return { container: { kind: location.kind, id: location.id }, spaceId: z.uuid().parse(value['spaceId']), position };
    }
  }
}

function moved(kind: Applied['nodeKind'], operation: string, itemId: string | null, outcome: StructureMoveOutcome<MoveSnapshot>): Applied | Unchanged {
  const nodeId = z.uuid().parse(z.record(z.string(), z.unknown()).parse(outcome.after)['id']);
  if (!outcome.changed) return { nodeKind: kind, nodeId, activity: null };
  return {
    nodeKind: kind,
    nodeId,
    activity: moveActivity(operation, itemId, outcome),
    before: placeOf(kind, outcome.before),
    after: placeOf(kind, outcome.after),
  };
}

async function localOnlySpaces(tx: Transaction, workspaceId: WorkspaceId, spaceIds: readonly (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(spaceIds.filter((id) => id !== null))];
  const rows = await tx
    .select({ id: spaces.id, localOnly: sql<boolean>`${spaces.aiPolicy} = 'local_only'` })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, ids)))
    .orderBy(asc(spaces.id))
    .for('share');
  return new Set(rows.map((row) => PolicyRow.parse(row)).filter((row) => row.localOnly).map((row) => row.id));
}

interface LocalOnlyCheck {
  readonly origin: { readonly spaceId: string | null; readonly resource: DomainResource } | null;
  readonly destination: readonly { readonly spaceId: string | null; readonly resource: DomainResource }[];
}

async function assertNoLocalOnly(tx: Transaction, workspaceId: WorkspaceId, check: LocalOnlyCheck, hideLocalOnly: boolean): Promise<void> {
  const ends = [...(check.origin === null ? [] : [check.origin]), ...check.destination];
  const localOnly = await localOnlySpaces(tx, workspaceId, ends.map((end) => end.spaceId));
  const hit = ends.find((end) => end.spaceId !== null && localOnly.has(end.spaceId));
  if (hit === undefined) return;
  throw new DomainFailure(hideLocalOnly ? notFound(hit.resource) : forbidden());
}

async function assertPlacesVisible(tx: Transaction, workspaceId: WorkspaceId, places: readonly NamedPlace[], hideLocalOnly: boolean): Promise<void> {
  if (!hideLocalOnly) return;
  for (const place of places) {
    if (!(await locationInScope(tx, workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly: true }, DocLocation.parse(place)))) throw new DomainFailure(notFound(place.kind));
  }
}

const parentPlace = (spaceId: string, folderId: string | null): NamedPlace => (folderId === null ? { kind: 'space', id: spaceId } : { kind: 'folder', id: folderId });

async function docIdOf(tx: Transaction, workspaceId: WorkspaceId, ref: string, hideLocalOnly: boolean): Promise<string> {
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        eq(items.type, 'doc'),
        eq(items.ref, DocRef.parse(ref)),
        sql`${items.archivedAt} is null and ${items.deletedAt} is null`,
        docInScope(workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly }),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  return IdRow.parse(row).id;
}

const chainSpaces = (chains: MoveChains) => ({ origin: chains.origin.spaceId, destination: chains.destination.spaceId });

async function runAction(tx: Transaction, brainCtx: ExecutionContext, person: ExecutionContext, request: ParsedChatStructureRequest, hideLocalOnly: boolean, indexing: IndexingQueue | null, traceId: string | null): Promise<Applied | Unchanged> {
  const { workspaceId } = brainCtx;
  const writer = { ctx: brainCtx, traceId, indexing };
  switch (request.action) {
    case 'create_folder': {
      const folder = normalizeCreateFolderInput({ spaceId: request.spaceId, parentFolderId: request.parentFolderId, name: request.name });
      await assertPlacesVisible(tx, workspaceId, [{ kind: 'space', id: folder.spaceId }, parentPlace(folder.spaceId, folder.parentFolderId)], hideLocalOnly);
      await lockWorkspaceStructure(tx, workspaceId);
      await assertNoLocalOnly(tx, workspaceId, { origin: null, destination: [{ spaceId: folder.spaceId, resource: 'space' }] }, hideLocalOnly);
      const chain = await locateFolderCreate(tx, brainCtx, folder);
      const created = await createFolderInTransaction(tx, brainCtx, folder, chain);
      return {
        nodeKind: 'folder',
        nodeId: created.id,
        activity: { operation: CREATE_FOLDER_OPERATION, itemId: null, before: null, after: created.after },
        before: null,
        after: { container: containerOf(folder.spaceId, folder.parentFolderId), spaceId: folder.spaceId, position: created.position },
      };
    }
    case 'create_list': {
      const list = normalizeCreateListInput({ spaceId: request.spaceId, folderId: request.folderId, name: request.name });
      await assertPlacesVisible(tx, workspaceId, [{ kind: 'space', id: list.spaceId }, parentPlace(list.spaceId, list.folderId)], hideLocalOnly);
      await lockWorkspaceStructure(tx, workspaceId);
      await assertNoLocalOnly(tx, workspaceId, { origin: null, destination: [{ spaceId: list.spaceId, resource: 'space' }] }, hideLocalOnly);
      await locateListCreate(tx, brainCtx, list);
      const created = await createListInTransaction(tx, brainCtx, list, person);
      return {
        nodeKind: 'list',
        nodeId: created.id,
        activity: { operation: CREATE_LIST_OPERATION, itemId: null, before: null, after: created.after },
        before: null,
        after: { container: containerOf(list.spaceId, list.folderId), spaceId: list.spaceId, position: created.position },
      };
    }
    case 'move_folder': {
      const move = normalizeAgentMoveFolderInput(request.folderId, request);
      await assertPlacesVisible(tx, workspaceId, [{ kind: 'space', id: move.spaceId }, parentPlace(move.spaceId, move.parentFolderId)], hideLocalOnly);
      const located = await locateFolderMove(tx, brainCtx, move);
      const ends = chainSpaces(located.chains);
      const resource = move.parentFolderId === null ? 'space' : 'folder';
      await assertNoLocalOnly(
        tx,
        workspaceId,
        { origin: { spaceId: ends.origin, resource: 'folder' }, destination: [{ spaceId: ends.destination, resource }, { spaceId: move.spaceId, resource: 'space' }] },
        hideLocalOnly,
      );
      return moved('folder', MOVE_FOLDER_OPERATION, null, await moveFolderInTransaction(tx, writer, located));
    }
    case 'move_list': {
      const move = normalizeAgentMoveListInput(request.listId, request);
      await assertPlacesVisible(tx, workspaceId, [{ kind: 'space', id: move.spaceId }, parentPlace(move.spaceId, move.folderId)], hideLocalOnly);
      const located = await locateListMove(tx, brainCtx, move);
      const ends = chainSpaces(located.chains);
      const resource = move.folderId === null ? 'space' : 'folder';
      await assertNoLocalOnly(
        tx,
        workspaceId,
        { origin: { spaceId: ends.origin, resource: 'list' }, destination: [{ spaceId: ends.destination, resource }, { spaceId: move.spaceId, resource: 'space' }] },
        hideLocalOnly,
      );
      return moved('list', MOVE_LIST_OPERATION, null, await moveListInTransaction(tx, writer, located));
    }
    case 'move_doc': {
      const docId = await docIdOf(tx, workspaceId, request.doc, hideLocalOnly);
      const neighbor = (ref: string | null) => (ref === null ? Promise.resolve(null) : docIdOf(tx, workspaceId, ref, hideLocalOnly));
      const move = normalizeAgentMoveDocInput(docId, { location: request.location, beforeDocId: await neighbor(request.beforeDoc), afterDocId: await neighbor(request.afterDoc) });
      await assertPlacesVisible(tx, workspaceId, [move.location], hideLocalOnly);
      const located = await locateDocMove(tx, brainCtx, move);
      const ends = chainSpaces(located.chains);
      await assertNoLocalOnly(tx, workspaceId, { origin: { spaceId: ends.origin, resource: 'doc' }, destination: [{ spaceId: ends.destination, resource: move.location.kind }] }, hideLocalOnly);
      return moved('doc', MOVE_DOC_OPERATION, docId, await moveDocInTransaction(tx, writer, located));
    }
    case 'reorder_space': {
      const move = normalizeAgentReorderSpaceInput(request.spaceId, request);
      await assertPlacesVisible(tx, workspaceId, [{ kind: 'space', id: move.spaceId }], hideLocalOnly);
      const located = await locateSpaceReorder(tx, brainCtx, move);
      await assertNoLocalOnly(tx, workspaceId, { origin: { spaceId: move.spaceId, resource: 'space' }, destination: [] }, hideLocalOnly);
      await assertNoLocalOnlyNeighbor(tx, workspaceId, [move.beforeSpaceId, move.afterSpaceId]);
      return moved('space', REORDER_SPACE_OPERATION, null, await reorderSpaceInTransaction(tx, writer, located));
    }
  }
}

async function nodeName(tx: Transaction, workspaceId: WorkspaceId, kind: Applied['nodeKind'], id: string): Promise<string> {
  const [row] =
    kind === 'folder'
      ? await tx.select({ name: folders.name }).from(folders).where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, id)))
      : kind === 'list'
        ? await tx.select({ name: lists.name }).from(lists).where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, id)))
        : kind === 'space'
          ? await tx.select({ name: spaces.name }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, id)))
          : await tx.select({ name: items.title }).from(items).where(and(eq(items.workspaceId, workspaceId), eq(items.id, id)));
  return NameRow.parse(row).name;
}

export function applyChatStructureAction(
  db: Database,
  context: ExecutionContextInput,
  target: ChatEditTarget,
  request: ChatStructureRequest,
  options: ChatEditOptions,
  indexingSource: IndexingSource | null = null,
): Promise<ChatStructureActionResult> {
  return executeIdempotentWrite(db, context, `${target.messageId}:${String(target.seq)}`, {
    access: 'delegated',
    span: SPAN_NAMES.chatEditApply,
    feature: FEATURES.chat,
    operation: CHAT_STRUCTURE_ACTION_OPERATION,
    normalize: () => ({ place: parseOrFail(Target, target), request: parseOrFail(ChatStructureRequest, request) }),
    hash: ({ request: parsed }) => ({ request: parsed, hideLocalOnly: options.hideLocalOnly }),
    storedSchema: ChatStructureActionResult,
    prepare: () => resolveIndexingQueue(indexingSource),
    onReplay: (_stored, span) => span.setAttribute(ATTRIBUTES.chatOutcome, 'replayed'),
    admit: async (tx, ctx, { place }) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, place.conversationId);
      await assertStreamingAnswer(tx, ctx.workspaceId, place.conversationId, place.messageId);
      await assertBrainAbility(tx, ctx.workspaceId, 'structure');
      return ensureBrainActor(tx, ctx.workspaceId);
    },
    run: async ({ tx, ctx, request: { place, request: parsed }, traceId, span, prepared: indexing, claimActorId: brainId }): Promise<WriteEffect<ChatStructureActionResult, ChatStructureActionResult>> => {
      const brainCtx: ExecutionContext = { workspaceId: ctx.workspaceId, actorId: brainId, ...(ctx.traceId === undefined ? {} : { traceId: ctx.traceId }) };
      const applied = await runAction(tx, brainCtx, ctx, parsed, options.hideLocalOnly, indexing, traceId);
      if (applied.activity === null) {
        const result: ChatStructureActionResult = { kind: 'unchanged', name: await nodeName(tx, ctx.workspaceId, applied.nodeKind, applied.nodeId) };
        span.setAttribute(ATTRIBUTES.chatOutcome, 'unchanged');
        return { stored: result, fresh: result };
      }
      const [written] = await tx
        .insert(activity)
        .values({ ...applied.activity, workspaceId: ctx.workspaceId, actorId: brainId, revision: null, traceId, sessionId: null })
        .returning({ id: activity.id });
      const name = await nodeName(tx, ctx.workspaceId, applied.nodeKind, applied.nodeId);
      const [row] = await tx
        .insert(chatStructureActions)
        .values({
          workspaceId: ctx.workspaceId,
          messageId: place.messageId,
          seq: place.seq,
          action: parsed.action,
          nodeKind: applied.nodeKind,
          folderId: applied.nodeKind === 'folder' ? applied.nodeId : null,
          listId: applied.nodeKind === 'list' ? applied.nodeId : null,
          docId: applied.nodeKind === 'doc' ? applied.nodeId : null,
          spaceId: applied.nodeKind === 'space' ? applied.nodeId : null,
          name,
          before: applied.before,
          after: applied.after,
          activityId: IdRow.parse(written).id,
          requestedByActorId: ctx.actorId,
        })
        .returning(STORED_COLUMNS);
      const result: ChatStructureActionResult = { kind: 'applied', action: await cardOf(tx, ctx.workspaceId, StoredRow.parse(row)) };
      span.setAttribute(ATTRIBUTES.chatResultCount, 1);
      span.setAttribute(ATTRIBUTES.chatOutcome, 'applied');
      return { stored: result, fresh: result };
    },
  }).then((outcome) => outcome.response);
}

const UndoTarget = z.strictObject({ conversationId: ConversationId, messageId: ChatMessageId, actionId: ChatStructureActionId });

async function spaceOfContainer(tx: Transaction, workspaceId: WorkspaceId, container: NamedPlace): Promise<string> {
  if (container.kind === 'space') return container.id;
  const table = container.kind === 'folder' ? folders : lists;
  const [row] = await tx.select({ id: table.spaceId }).from(table).where(and(eq(table.workspaceId, workspaceId), eq(table.id, container.id)));
  return IdRow.parse(row).id;
}

const changedAfter = () => new DomainFailure(validation([{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }]));

export function undoChatStructureAction(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  actionId: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<{ response: ChatUndoStructureActionResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatEditUndo,
      operation: UNDO_CHAT_STRUCTURE_ACTION_OPERATION,
      normalize: () => parseOrFail(UndoTarget, { conversationId, messageId, actionId }),
      responseSchema: ChatUndoStructureActionResponse,
      run: async (tx, ctx, request, traceId, span) => {
        await lockConversation(tx, ctx, request.conversationId);
        await lockWorkspaceStructure(tx, ctx.workspaceId);
        const [found] = await tx
          .select(STORED_COLUMNS)
          .from(chatStructureActions)
          .innerJoin(chatMessages, and(eq(chatMessages.workspaceId, chatStructureActions.workspaceId), eq(chatMessages.id, chatStructureActions.messageId)))
          .where(
            and(
              eq(chatStructureActions.workspaceId, ctx.workspaceId),
              eq(chatStructureActions.id, request.actionId),
              eq(chatStructureActions.messageId, request.messageId),
              eq(chatMessages.conversationItemId, request.conversationId),
            ),
          )
          .for('update', { of: chatStructureActions });
        if (found === undefined) throw new DomainFailure(notFound('chat_message'));
        const row = StoredRow.parse(found);
        const cardNow = async (state: 'applied' | 'undone') => ChatUndoStructureActionResponse.parse({ action: await cardOf(tx, ctx.workspaceId, { ...row, state }) });
        if (row.state === 'undone') {
          span.setAttribute(ATTRIBUTES.chatOutcome, 'already_undone');
          return cardNow('undone');
        }
        const nodeId = nodeIdOf(row);
        const kind = STRUCTURE_ACTION_NODE[row.action];
        if (createsContainer(row.action)) {
          const outcome = await archiveCreatedContainerInTransaction(tx, ctx, { kind: kind === 'folder' ? 'folder' : 'list', id: nodeId }, {
            operation: UNDO_CHAT_STRUCTURE_ACTION_OPERATION,
            compensatedActivityId: row.activityId,
            traceId,
          });
          if (outcome !== 'archived') throw changedAfter();
        } else {
          const now = NodeState.parse((await readNodesNow(tx, ctx.workspaceId, nodeIdsOf([row]))).get(nodeId));
          if (!stillWhereLeft(row.after, now)) throw changedAfter();
          const before = StoredPlace.parse(row.before);
          const place = before.container === null ? null : { ...before.container, spaceId: await spaceOfContainer(tx, ctx.workspaceId, before.container) };
          const indexing = await resolveIndexingQueue(indexingSource);
          await moveBackInTransaction(tx, ctx, { kind, id: nodeId, request: { place, position: before.position } }, {
            operation: UNDO_CHAT_STRUCTURE_ACTION_OPERATION,
            compensatedActivityId: row.activityId,
            indexing,
            traceId,
          }).catch((error: unknown) => {
            throw refusalAsChangedAfter(error);
          });
        }
        await tx
          .update(chatStructureActions)
          .set({ state: 'undone', undoneAt: sql`now()` })
          .where(and(eq(chatStructureActions.workspaceId, ctx.workspaceId), eq(chatStructureActions.id, request.actionId)));
        span.setAttribute(ATTRIBUTES.chatOutcome, 'undone');
        span.setAttribute(ATTRIBUTES.chatResultCount, 1);
        return cardNow('undone');
      },
    },
    FEATURES.chat,
  );
}
