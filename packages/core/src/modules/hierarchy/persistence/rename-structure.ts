import {
  DocLocation,
  notFound,
  RenameFolderResponse,
  RenameListResponse,
  RenameSpaceResponse,
  type DomainResource,
  type ExecutionContext,
  type ExecutionContextInput,
  type RenameStructureInput,
} from '@physalis/contracts';
import { folders, lists, spaces, type Database } from '@physalis/db';
import { SPAN_NAMES, type SpanName } from '@physalis/telemetry';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RenameFolderResult, RenameListResult, RenameSpaceResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE, type TargetChain } from '../../../shared/domain/index.ts';
import {
  normalizeRenameFolderInput,
  normalizeRenameListInput,
  normalizeRenameSpaceInput,
  RENAME_FOLDER_OPERATION,
  RENAME_LIST_OPERATION,
  RENAME_SPACE_OPERATION,
  type NormalizedRenameFolder,
  type NormalizedRenameList,
  type NormalizedRenameSpace,
} from '../domain/rename-structure.ts';
import type { CanonicalValue } from '../../../shared/domain/index.ts';
import { assertAgentDestination, chainFrom, enqueueIndexing, executeIdempotentWrite, resolveIndexingQueue, rootOnly, type IndexingSource } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { liveTasksUnder, type ReindexContainer } from './move-support.ts';
import { locationInScope } from './scoped-hierarchy.ts';

interface Node {
  readonly id: string;
  readonly name: string;
}

interface Locked<Response> {
  readonly node: Response;
  readonly chain: TargetChain;
}

interface RenameWrite<Normalized extends CanonicalValue & { readonly name: string }, Response extends Node> {
  readonly span: SpanName;
  readonly operation: string;
  readonly resource: DomainResource;
  readonly responseSchema: z.ZodType<Response>;
  readonly normalize: (id: unknown, input: unknown) => Normalized;
  readonly location: (request: Normalized) => DocLocation;
  readonly lock: (tx: Transaction, ctx: ExecutionContext, request: Normalized, activeOnly: boolean) => Promise<Locked<Response> | undefined>;
  readonly apply: (tx: Transaction, ctx: ExecutionContext, id: string, name: string) => Promise<unknown>;
  readonly container: (id: string) => ReindexContainer;
}

async function writeRename<Normalized extends CanonicalValue & { readonly name: string }, Response extends Node>(
  db: Database,
  context: ExecutionContextInput,
  id: unknown,
  input: unknown,
  idempotencyKey: string,
  write: RenameWrite<Normalized, Response>,
  indexing: IndexingSource | null,
): Promise<{ response: Response; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: write.span,
    feature: FEATURES.structure,
    operation: write.operation,
    normalize: () => write.normalize(id, input),
    hash: (normalized) => normalized,
    storedSchema: write.responseSchema,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request: normalized, prepared, recordActivity }) => {
      const current = (await write.lock(tx, ctx, normalized, false))?.node;
      if (current === undefined) throw new DomainFailure(notFound(write.resource));
      const response = write.responseSchema.parse({ ...current, name: normalized.name });
      if (current.name !== normalized.name) {
        await write.apply(tx, ctx, current.id, normalized.name);
        await recordActivity({
          operation: write.operation,
          itemId: null,
          before: { id: current.id, name: current.name },
          after: { id: current.id, name: normalized.name },
          revision: null,
          sessionId: null,
        });
        await enqueueIndexing(tx, prepared, ctx.workspaceId, await liveTasksUnder(tx, ctx.workspaceId, write.container(current.id)));
      }
      return { stored: response, fresh: response };
    },
  });
}

async function writeAgentRename<Normalized extends CanonicalValue & { readonly name: string }, Response extends Node>(
  db: Database,
  context: ExecutionContextInput,
  id: unknown,
  input: unknown,
  idempotencyKey: string,
  now: Date,
  write: RenameWrite<Normalized, Response>,
  indexing: IndexingSource | null,
): Promise<{ response: Response; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.rename_space,
    now,
    tokenTargets: async (tx, ctx, normalized, scope) => {
      if (!(await locationInScope(tx, ctx.workspaceId, rootOnly(scope), write.location(normalized)))) throw new DomainFailure(notFound(write.resource));
    },
    span: write.span,
    feature: FEATURES.structure,
    operation: write.operation,
    normalize: () => write.normalize(id, input),
    hash: (normalized) => normalized,
    storedSchema: write.responseSchema,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request: normalized, gate, prepared, recordActivity }) => {
      const agent = await gate.authorize();
      const locked = await write.lock(tx, ctx, normalized, true);
      if (locked === undefined) throw new DomainFailure(notFound(write.resource));
      const { node: current, chain } = locked;
      await assertAgentDestination(tx, agent.write, [chain]);
      const response = write.responseSchema.parse({ ...current, name: normalized.name });
      if (current.name !== normalized.name) {
        const sessionId = await agent.charge(() => Promise.resolve(chain));
        await write.apply(tx, ctx, current.id, normalized.name);
        await recordActivity({
          operation: write.operation,
          itemId: null,
          before: { id: current.id, name: current.name },
          after: { id: current.id, name: normalized.name },
          revision: null,
          sessionId,
        });
        await enqueueIndexing(tx, prepared, ctx.workspaceId, await liveTasksUnder(tx, ctx.workspaceId, write.container(current.id)));
      }
      return { stored: response, fresh: response };
    },
  });
}

const SPACE_RENAME: RenameWrite<NormalizedRenameSpace, RenameSpaceResponse> = {
  span: SPAN_NAMES.spaceRename,
  operation: RENAME_SPACE_OPERATION,
  resource: 'space',
  responseSchema: RenameSpaceResponse,
  normalize: normalizeRenameSpaceInput,
  location: (request) => DocLocation.parse({ kind: 'space', id: request.spaceId }),
  container: (id) => ({ kind: 'space', id }),
  apply: (tx, ctx, id, name) => tx.update(spaces).set({ name }).where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.id, id))),
  lock: async (tx, ctx, request, activeOnly) => {
    const [row] = await tx
      .select({ id: spaces.id, name: spaces.name })
      .from(spaces)
      .where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.id, request.spaceId), activeOnly ? isNull(spaces.archivedAt) : undefined))
      .for('no key update');
    return row === undefined ? undefined : { node: RenameSpaceResponse.parse(row), chain: chainFrom(row.id, null, null) };
  },
};

const FOLDER_RENAME: RenameWrite<NormalizedRenameFolder, RenameFolderResponse> = {
  span: SPAN_NAMES.folderRename,
  operation: RENAME_FOLDER_OPERATION,
  resource: 'folder',
  responseSchema: RenameFolderResponse,
  normalize: normalizeRenameFolderInput,
  location: (request) => DocLocation.parse({ kind: 'folder', id: request.folderId }),
  container: (id) => ({ kind: 'folder', id }),
  apply: (tx, ctx, id, name) => tx.update(folders).set({ name }).where(and(eq(folders.workspaceId, ctx.workspaceId), eq(folders.id, id))),
  lock: async (tx, ctx, request, activeOnly) => {
    const [row] = await tx
      .select({ id: folders.id, spaceId: folders.spaceId, name: folders.name, pathIds: folders.pathIds })
      .from(folders)
      .where(and(eq(folders.workspaceId, ctx.workspaceId), eq(folders.id, request.folderId), activeOnly ? isNull(folders.archivedAt) : undefined))
      .for('no key update');
    return row === undefined ? undefined : { node: RenameFolderResponse.parse(row), chain: chainFrom(row.spaceId, row.pathIds, null) };
  },
};

const LIST_RENAME: RenameWrite<NormalizedRenameList, RenameListResponse> = {
  span: SPAN_NAMES.listRename,
  operation: RENAME_LIST_OPERATION,
  resource: 'list',
  responseSchema: RenameListResponse,
  normalize: normalizeRenameListInput,
  location: (request) => DocLocation.parse({ kind: 'list', id: request.listId }),
  container: (id) => ({ kind: 'list', id }),
  apply: (tx, ctx, id, name) => tx.update(lists).set({ name }).where(and(eq(lists.workspaceId, ctx.workspaceId), eq(lists.id, id))),
  lock: async (tx, ctx, request, activeOnly) => {
    const [row] = await tx
      .select({
        id: lists.id,
        spaceId: lists.spaceId,
        folderId: lists.folderId,
        name: lists.name,
        folderPath: sql<string[] | null>`(select f.path_ids from folders f where f.workspace_id = ${lists.workspaceId} and f.id = ${lists.folderId})`,
      })
      .from(lists)
      .where(and(eq(lists.workspaceId, ctx.workspaceId), eq(lists.id, request.listId), activeOnly ? isNull(lists.archivedAt) : undefined))
      .for('no key update');
    if (row === undefined) return undefined;
    return { node: RenameListResponse.parse(row), chain: chainFrom(row.spaceId, z.array(z.uuid()).nullable().parse(row.folderPath), row.id) };
  },
};

export function renameSpaceOutcome(
  db: Database,
  context: ExecutionContextInput,
  spaceId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<RenameSpaceResult> {
  return writeRename(db, context, spaceId, input, idempotencyKey, SPACE_RENAME, indexing);
}

export function renameFolderOutcome(
  db: Database,
  context: ExecutionContextInput,
  folderId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<RenameFolderResult> {
  return writeRename(db, context, folderId, input, idempotencyKey, FOLDER_RENAME, indexing);
}

export function renameListOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<RenameListResult> {
  return writeRename(db, context, listId, input, idempotencyKey, LIST_RENAME, indexing);
}

export function agentRenameSpaceOutcome(
  db: Database,
  context: ExecutionContextInput,
  spaceId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null,
): Promise<RenameSpaceResult> {
  return writeAgentRename(db, context, spaceId, input, idempotencyKey, now, SPACE_RENAME, indexing);
}

export function agentRenameFolderOutcome(
  db: Database,
  context: ExecutionContextInput,
  folderId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null,
): Promise<RenameFolderResult> {
  return writeAgentRename(db, context, folderId, input, idempotencyKey, now, FOLDER_RENAME, indexing);
}

export function agentRenameListOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: RenameStructureInput,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null,
): Promise<RenameListResult> {
  return writeAgentRename(db, context, listId, input, idempotencyKey, now, LIST_RENAME, indexing);
}
