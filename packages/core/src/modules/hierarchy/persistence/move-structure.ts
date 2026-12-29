import {
  AgentMoveFolderResponse,
  AgentMoveListResponse,
  AgentReorderSpaceResponse,
  MoveFolderResponse,
  MoveListResponse,
  notFound,
  ReorderSpaceResponse,
  type ExecutionContext,
  type ExecutionContextInput,
  type MoveFolderInput,
  type MoveListInput,
  type ReorderSpaceInput,
} from '@physalis/contracts';
import { folders, lists, spaces, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type {
  AgentMoveFolderResult,
  AgentMoveListResult,
  AgentReorderSpaceResult,
  MoveFolderResult,
  MoveListResult,
  ReorderSpaceResult,
} from '../domain/results.ts';
import {
  assertFolderInGivenSpace,
  assertNoFolderCycle,
  assertSubtreeFits,
  decidePolicyChange,
  MOVE_FOLDER_OPERATION,
  MOVE_LIST_OPERATION,
  moveActivity,
  normalizeAgentMoveFolderInput,
  normalizeAgentMoveListInput,
  normalizeAgentReorderSpaceInput,
  normalizeMoveFolderInput,
  normalizeMoveListInput,
  normalizeReorderSpaceInput,
  planSiblingPlacement,
  REORDER_SPACE_OPERATION,
  subtreeHeight,
  type NormalizedMoveFolder,
  type NormalizedMoveList,
  type NormalizedReorderSpace,
} from '../domain/move-structure.ts';
import { DomainFailure, WORKSPACE_LEVEL, type Positioned } from '../../../shared/domain/index.ts';
import {
  chainFrom,
  enqueueIndexing,
  executeIdempotentWrite,
  FEATURES,
  folderPathArchived,
  lockWorkspaceStructure,
  prepareNothing,
  resolveIndexingQueue,
  rootOnly,
  uuidArray,
  type IndexingSource,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { assertSpaceExists } from './access.ts';
import { assertNoLocalOnlyNeighbor, writeAgentMove } from './agent-move.ts';
import {
  liveDocsUnder,
  liveTasksUnder,
  lockSpacePolicies,
  type MoveChains,
  type SpacePolicies,
  type StructureMoveOutcome,
  type StructureMoveWriter,
} from './move-support.ts';
import { folderGroup, groupPlacedPosition, listGroup, spaceGroup } from './positions.ts';
import { locationInScope } from './scoped-hierarchy.ts';

const SpaceSnapshot = z.object({ id: z.uuid(), position: z.string() });
type SpaceSnapshot = z.infer<typeof SpaceSnapshot>;

export interface LocatedSpaceReorder {
  readonly request: NormalizedReorderSpace;
  readonly space: SpaceSnapshot;
  readonly chains: MoveChains;
}

async function visibleSpaces(tx: Transaction, workspaceId: string): Promise<Positioned[]> {
  return tx
    .select({ id: spaces.id, position: spaces.position })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), isNull(spaces.archivedAt)))
    .orderBy(asc(spaces.position), asc(spaces.id));
}

export interface StructureContainer {
  readonly spaceId: string;
  readonly folderId: string | null;
}

export async function structureSiblings(
  tx: Transaction,
  workspaceId: string,
  target: { readonly kind: 'space' } | { readonly kind: 'folder' | 'list'; readonly container: StructureContainer },
): Promise<Positioned[]> {
  switch (target.kind) {
    case 'space':
      return visibleSpaces(tx, workspaceId);
    case 'folder':
      return visibleFolders(tx, workspaceId, target.container);
    case 'list':
      return visibleLists(tx, workspaceId, target.container);
  }
}

export async function locateSpaceReorder(tx: Transaction, ctx: ExecutionContext, request: NormalizedReorderSpace): Promise<LocatedSpaceReorder> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const [row] = await tx
    .select({ id: spaces.id, position: spaces.position })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.id, request.spaceId), isNull(spaces.archivedAt)))
    .for('no key update');
  if (row === undefined) throw new DomainFailure(notFound('space'));
  const space = SpaceSnapshot.parse(row);
  return { request, space, chains: { origin: chainFrom(space.id, null, null), destination: WORKSPACE_LEVEL } };
}

export async function reorderSpaceInTransaction(tx: Transaction, writer: StructureMoveWriter, located: LocatedSpaceReorder): Promise<StructureMoveOutcome<SpaceSnapshot>> {
  const { request, space, chains } = located;
  const placement = planSiblingPlacement(await visibleSpaces(tx, writer.ctx.workspaceId), space.id, { before: request.beforeSpaceId, after: request.afterSpaceId });
  if (placement.unchanged) return { before: space, after: space, changed: false, chains };
  const position = await groupPlacedPosition(tx, spaceGroup(writer.ctx.workspaceId), placement);
  await tx.update(spaces).set({ position }).where(and(eq(spaces.workspaceId, writer.ctx.workspaceId), eq(spaces.id, space.id)));
  return { before: space, after: { id: space.id, position }, changed: true, chains };
}

const FolderRow = z.object({ id: z.uuid(), spaceId: z.uuid(), parentFolderId: z.uuid().nullable(), pathIds: z.array(z.uuid()), position: z.string() });
const ParentRow = z.object({ spaceId: z.uuid(), pathIds: z.array(z.uuid()) });
const Deepest = z.object({ deepest: z.int().min(1) });

export type FolderSnapshot = {
  readonly id: string;
  readonly spaceId: string;
  readonly parentFolderId: string | null;
  readonly position: string;
};

export interface LocatedFolderMove {
  readonly request: NormalizedMoveFolder;
  readonly folder: z.infer<typeof FolderRow>;
  readonly parent: z.infer<typeof ParentRow> | null;
  readonly height: number;
  readonly policies: SpacePolicies | null;
  readonly chains: MoveChains;
}

const folderActive = () => sql`not ${folderPathArchived(folders.pathIds)}`;

export async function locateFolderMove(tx: Transaction, ctx: ExecutionContext, request: NormalizedMoveFolder): Promise<LocatedFolderMove> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const [row] = await tx
    .select({ id: folders.id, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId, pathIds: folders.pathIds, position: folders.position })
    .from(folders)
    .where(and(eq(folders.workspaceId, ctx.workspaceId), eq(folders.id, request.folderId), folderActive()));
  if (row === undefined) throw new DomainFailure(notFound('folder'));
  const folder = FolderRow.parse(row);
  await assertSpaceExists(tx, ctx.workspaceId, request.spaceId);
  let parent: z.infer<typeof ParentRow> | null = null;
  if (request.parentFolderId !== null) {
    const [parentRow] = await tx
      .select({ spaceId: folders.spaceId, pathIds: folders.pathIds })
      .from(folders)
      .where(and(eq(folders.workspaceId, ctx.workspaceId), eq(folders.id, request.parentFolderId), folderActive()));
    if (parentRow === undefined) throw new DomainFailure(notFound('folder'));
    parent = ParentRow.parse(parentRow);
  }
  const destinationSpace = parent?.spaceId ?? request.spaceId;
  const policies = folder.spaceId === destinationSpace ? null : await lockSpacePolicies(tx, ctx.workspaceId, folder.spaceId, destinationSpace);
  if (folder.spaceId !== request.spaceId || folder.parentFolderId !== request.parentFolderId) {
    await tx.execute(sql`select id from folders where workspace_id = ${ctx.workspaceId}::uuid and path_ids @> array[${folder.id}::uuid] order by id for update`);
  } else {
    await tx.execute(sql`select id from folders where workspace_id = ${ctx.workspaceId}::uuid and id = ${folder.id}::uuid for no key update`);
  }
  const deepest = await tx.execute(
    sql`select max(cardinality(path_ids))::int as deepest from folders where workspace_id = ${ctx.workspaceId}::uuid and path_ids @> array[${folder.id}::uuid]`,
  );
  const height = subtreeHeight(folder.pathIds.length, Deepest.parse(deepest.rows[0]).deepest);
  const chains = { origin: chainFrom(folder.spaceId, folder.pathIds, null), destination: chainFrom(destinationSpace, parent?.pathIds ?? [], null) };
  return { request, folder, parent, height, policies, chains };
}

async function visibleFolders(tx: Transaction, workspaceId: string, container: StructureContainer): Promise<Positioned[]> {
  return tx
    .select({ id: folders.id, position: folders.position })
    .from(folders)
    .where(
      and(
        eq(folders.workspaceId, workspaceId),
        eq(folders.spaceId, container.spaceId),
        container.folderId === null ? isNull(folders.parentFolderId) : eq(folders.parentFolderId, container.folderId),
        isNull(folders.archivedAt),
      ),
    )
    .orderBy(asc(folders.position), asc(folders.id));
}

export async function moveFolderInTransaction(tx: Transaction, writer: StructureMoveWriter, located: LocatedFolderMove): Promise<StructureMoveOutcome<FolderSnapshot>> {
  const { request, folder, parent, policies, chains } = located;
  const { workspaceId } = writer.ctx;
  if (parent !== null) assertFolderInGivenSpace(parent.spaceId, request.spaceId, 'parentFolderId');
  const parentPath = parent?.pathIds ?? [];
  assertNoFolderCycle(parentPath, folder.id);
  assertSubtreeFits(parentPath.length, located.height);
  if (policies !== null) decidePolicyChange(policies.from, policies.to, request.aiPolicyChange);
  const before: FolderSnapshot = { id: folder.id, spaceId: folder.spaceId, parentFolderId: folder.parentFolderId, position: folder.position };
  const placement = planSiblingPlacement(await visibleFolders(tx, workspaceId, { spaceId: request.spaceId, folderId: request.parentFolderId }), folder.id, { before: request.beforeFolderId, after: request.afterFolderId });
  if (placement.unchanged) return { before, after: before, changed: false, chains };
  const position = await groupPlacedPosition(tx, folderGroup(workspaceId, request.spaceId, request.parentFolderId), placement);
  if (folder.spaceId !== request.spaceId || folder.parentFolderId !== request.parentFolderId) {
    await tx.execute(sql`
      with moved as (
        update folders set
          space_id = ${request.spaceId}::uuid,
          path_ids = ${uuidArray(parentPath)} || path_ids[array_position(path_ids, ${folder.id}::uuid):],
          parent_folder_id = case when id = ${folder.id}::uuid then ${request.parentFolderId}::uuid else parent_folder_id end,
          position = case when id = ${folder.id}::uuid then ${position} else position end
        where workspace_id = ${workspaceId}::uuid and path_ids @> array[${folder.id}::uuid]
        returning id
      )
      update lists set space_id = ${request.spaceId}::uuid
      where workspace_id = ${workspaceId}::uuid and folder_id in (select id from moved) and space_id <> ${request.spaceId}::uuid`);
  } else {
    await tx.update(folders).set({ position }).where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, folder.id)));
  }
  const container = { kind: 'folder', id: folder.id } as const;
  const docIds = folder.spaceId === request.spaceId ? [] : await liveDocsUnder(tx, workspaceId, container);
  await enqueueIndexing(tx, writer.indexing, workspaceId, [...(await liveTasksUnder(tx, workspaceId, container)), ...docIds]);
  return { before, after: { id: folder.id, spaceId: request.spaceId, parentFolderId: request.parentFolderId, position }, changed: true, chains };
}

const ListRow = z.object({ id: z.uuid(), spaceId: z.uuid(), folderId: z.uuid().nullable(), folderPath: z.array(z.uuid()), position: z.string() });

export type ListSnapshot = {
  readonly id: string;
  readonly spaceId: string;
  readonly folderId: string | null;
  readonly position: string;
};

export interface LocatedListMove {
  readonly request: NormalizedMoveList;
  readonly list: z.infer<typeof ListRow>;
  readonly folder: z.infer<typeof ParentRow> | null;
  readonly policies: SpacePolicies | null;
  readonly chains: MoveChains;
}

export async function locateListMove(tx: Transaction, ctx: ExecutionContext, request: NormalizedMoveList): Promise<LocatedListMove> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const [row] = await tx
    .select({
      id: lists.id,
      spaceId: lists.spaceId,
      folderId: lists.folderId,
      folderPath: sql<string[]>`coalesce(${folders.pathIds}, '{}'::uuid[])`,
      position: lists.position,
    })
    .from(lists)
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, ctx.workspaceId), eq(lists.id, request.listId), isNull(lists.archivedAt), folderActive()));
  if (row === undefined) throw new DomainFailure(notFound('list'));
  const list = ListRow.parse(row);
  await assertSpaceExists(tx, ctx.workspaceId, request.spaceId);
  let folder: z.infer<typeof ParentRow> | null = null;
  if (request.folderId !== null) {
    const [folderRow] = await tx
      .select({ spaceId: folders.spaceId, pathIds: folders.pathIds })
      .from(folders)
      .where(and(eq(folders.workspaceId, ctx.workspaceId), eq(folders.id, request.folderId), folderActive()));
    if (folderRow === undefined) throw new DomainFailure(notFound('folder'));
    folder = ParentRow.parse(folderRow);
  }
  const destinationSpace = folder?.spaceId ?? request.spaceId;
  const policies = list.spaceId === destinationSpace ? null : await lockSpacePolicies(tx, ctx.workspaceId, list.spaceId, destinationSpace);
  await tx.execute(sql`select id from lists where workspace_id = ${ctx.workspaceId}::uuid and id = ${list.id}::uuid for no key update`);
  const chains = { origin: chainFrom(list.spaceId, list.folderPath, list.id), destination: chainFrom(destinationSpace, folder?.pathIds ?? [], null) };
  return { request, list, folder, policies, chains };
}

async function visibleLists(tx: Transaction, workspaceId: string, container: StructureContainer): Promise<Positioned[]> {
  return tx
    .select({ id: lists.id, position: lists.position })
    .from(lists)
    .where(
      and(
        eq(lists.workspaceId, workspaceId),
        eq(lists.spaceId, container.spaceId),
        container.folderId === null ? isNull(lists.folderId) : eq(lists.folderId, container.folderId),
        isNull(lists.archivedAt),
      ),
    )
    .orderBy(asc(lists.position), asc(lists.id));
}

export async function moveListInTransaction(tx: Transaction, writer: StructureMoveWriter, located: LocatedListMove): Promise<StructureMoveOutcome<ListSnapshot>> {
  const { request, list, folder, policies, chains } = located;
  const { workspaceId } = writer.ctx;
  if (folder !== null) assertFolderInGivenSpace(folder.spaceId, request.spaceId, 'folderId');
  if (policies !== null) decidePolicyChange(policies.from, policies.to, request.aiPolicyChange);
  const before: ListSnapshot = { id: list.id, spaceId: list.spaceId, folderId: list.folderId, position: list.position };
  const placement = planSiblingPlacement(await visibleLists(tx, workspaceId, { spaceId: request.spaceId, folderId: request.folderId }), list.id, { before: request.beforeListId, after: request.afterListId });
  if (placement.unchanged) return { before, after: before, changed: false, chains };
  const position = await groupPlacedPosition(tx, listGroup(workspaceId, request.spaceId, request.folderId), placement);
  await tx
    .update(lists)
    .set({ spaceId: request.spaceId, folderId: request.folderId, position })
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, list.id)));
  const container = { kind: 'list', id: list.id } as const;
  const docIds = list.spaceId === request.spaceId ? [] : await liveDocsUnder(tx, workspaceId, container);
  await enqueueIndexing(tx, writer.indexing, workspaceId, [...(await liveTasksUnder(tx, workspaceId, container)), ...docIds]);
  return { before, after: { id: list.id, spaceId: request.spaceId, folderId: request.folderId, position }, changed: true, chains };
}

export function reorderSpaceOutcome(
  db: Database,
  context: ExecutionContextInput,
  spaceId: string,
  input: ReorderSpaceInput,
  idempotencyKey: string,
): Promise<ReorderSpaceResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.spaceReorder,
    feature: FEATURES.structure,
    operation: REORDER_SPACE_OPERATION,
    normalize: () => normalizeReorderSpaceInput(spaceId, input),
    hash: (request) => request,
    storedSchema: ReorderSpaceResponse,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request, traceId, recordActivity }) => {
      const located = await locateSpaceReorder(tx, ctx, request);
      const outcome = await reorderSpaceInTransaction(tx, { ctx, traceId, indexing: null }, located);
      if (outcome.changed) await recordActivity({ ...moveActivity(REORDER_SPACE_OPERATION, null, outcome), sessionId: null });
      const response = ReorderSpaceResponse.parse({ id: request.spaceId });
      return { stored: response, fresh: response };
    },
  });
}

export function moveFolderOutcome(
  db: Database,
  context: ExecutionContextInput,
  folderId: string,
  input: MoveFolderInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<MoveFolderResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.folderMove,
    feature: FEATURES.structure,
    operation: MOVE_FOLDER_OPERATION,
    normalize: () => normalizeMoveFolderInput(folderId, input),
    hash: (request) => request,
    storedSchema: MoveFolderResponse,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request, traceId, prepared, recordActivity }) => {
      const located = await locateFolderMove(tx, ctx, request);
      const outcome = await moveFolderInTransaction(tx, { ctx, traceId, indexing: prepared }, located);
      if (outcome.changed) await recordActivity({ ...moveActivity(MOVE_FOLDER_OPERATION, null, outcome), sessionId: null });
      const response = MoveFolderResponse.parse({ id: request.folderId, spaceId: request.spaceId, parentFolderId: request.parentFolderId });
      return { stored: response, fresh: response };
    },
  });
}

export function moveListOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: MoveListInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<MoveListResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.listMove,
    feature: FEATURES.structure,
    operation: MOVE_LIST_OPERATION,
    normalize: () => normalizeMoveListInput(listId, input),
    hash: (request) => request,
    storedSchema: MoveListResponse,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request, traceId, prepared, recordActivity }) => {
      const located = await locateListMove(tx, ctx, request);
      const outcome = await moveListInTransaction(tx, { ctx, traceId, indexing: prepared }, located);
      if (outcome.changed) await recordActivity({ ...moveActivity(MOVE_LIST_OPERATION, null, outcome), sessionId: null });
      const response = MoveListResponse.parse({ id: request.listId, spaceId: request.spaceId, folderId: request.folderId });
      return { stored: response, fresh: response };
    },
  });
}

export function agentReorderSpaceOutcome(
  db: Database,
  context: ExecutionContextInput,
  spaceId: unknown,
  input: unknown,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<AgentReorderSpaceResult> {
  return writeAgentMove(db, context, idempotencyKey, now, null, {
    span: SPAN_NAMES.spaceReorder,
    feature: FEATURES.structure,
    operation: REORDER_SPACE_OPERATION,
    normalize: () => normalizeAgentReorderSpaceInput(spaceId, input),
    storedSchema: AgentReorderSpaceResponse,
    tokenTargets: async (tx, ctx, request, scope) => {
      if (!(await locationInScope(tx, ctx.workspaceId, rootOnly(scope), { kind: 'space', id: request.spaceId }))) throw new DomainFailure(notFound('space'));
    },
    locate: locateSpaceReorder,
    guard: (tx, ctx, request) => assertNoLocalOnlyNeighbor(tx, ctx.workspaceId, [request.beforeSpaceId, request.afterSpaceId]),
    apply: reorderSpaceInTransaction,
    itemId: () => null,
    respond: (request, _located, outcome) => AgentReorderSpaceResponse.parse({ id: request.spaceId, changed: outcome.changed }),
  });
}

export function agentMoveFolderOutcome(
  db: Database,
  context: ExecutionContextInput,
  folderId: unknown,
  input: unknown,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null = null,
): Promise<AgentMoveFolderResult> {
  return writeAgentMove(db, context, idempotencyKey, now, indexing, {
    span: SPAN_NAMES.folderMove,
    feature: FEATURES.structure,
    operation: MOVE_FOLDER_OPERATION,
    normalize: () => normalizeAgentMoveFolderInput(folderId, input),
    storedSchema: AgentMoveFolderResponse,
    tokenTargets: async (tx, ctx, request, scope) => {
      if (!(await locationInScope(tx, ctx.workspaceId, rootOnly(scope), { kind: 'folder', id: request.folderId }))) throw new DomainFailure(notFound('folder'));
    },
    locate: locateFolderMove,
    apply: moveFolderInTransaction,
    itemId: () => null,
    respond: (request, _located, outcome) =>
      AgentMoveFolderResponse.parse({ id: request.folderId, spaceId: outcome.after.spaceId, parentFolderId: outcome.after.parentFolderId, changed: outcome.changed }),
  });
}

export function agentMoveListOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: unknown,
  input: unknown,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null = null,
): Promise<AgentMoveListResult> {
  return writeAgentMove(db, context, idempotencyKey, now, indexing, {
    span: SPAN_NAMES.listMove,
    feature: FEATURES.structure,
    operation: MOVE_LIST_OPERATION,
    normalize: () => normalizeAgentMoveListInput(listId, input),
    storedSchema: AgentMoveListResponse,
    tokenTargets: async (tx, ctx, request, scope) => {
      if (!(await locationInScope(tx, ctx.workspaceId, rootOnly(scope), { kind: 'list', id: request.listId }))) throw new DomainFailure(notFound('list'));
    },
    locate: locateListMove,
    apply: moveListInTransaction,
    itemId: () => null,
    respond: (request, _located, outcome) =>
      AgentMoveListResponse.parse({ id: request.listId, spaceId: outcome.after.spaceId, folderId: outcome.after.folderId, changed: outcome.changed }),
  });
}
