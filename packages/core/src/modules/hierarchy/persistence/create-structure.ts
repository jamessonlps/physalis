import {
  CreateFolderResponse,
  CreateListResponse,
  CreateSpaceResponse,
  type CreateFolderInput,
  type CreateListInput,
  type CreateSpaceInput,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { lists, spaces, statuses, type Database } from '@physalis/db';
import { SPAN_NAMES, type SpanName } from '@physalis/telemetry';
import { z } from 'zod';
import type { CreateFolderResult, CreateListResult, CreateSpaceResult } from '../domain/results.ts';
import {
  assertCanNestFolder,
  CREATE_FOLDER_OPERATION,
  CREATE_LIST_OPERATION,
  CREATE_SPACE_OPERATION,
  normalizeCreateFolderInput,
  normalizeCreateListInput,
  normalizeCreateSpaceInput,
  type NormalizedCreateFolder,
  type NormalizedCreateList,
} from '../domain/create-structure.ts';
import { defaultStatuses } from '../domain/default-statuses.ts';
import { positionAfter, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import type { CanonicalValue } from '../../../shared/domain/index.ts';
import { WORKSPACE_LEVEL, type TargetChain } from '../../../shared/domain/index.ts';
import { assertFolderInSpace, assertSpaceExists } from './access.ts';
import { chainFrom, insertFolder } from '../../../shared/persistence/index.ts';
import { executeIdempotentWrite, NO_EXISTING_TARGET, prepareNothing } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { lastFolderPosition, lastListPosition, lastSpacePosition } from './positions.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { writerLocale } from '../../../shared/persistence/index.ts';

const InsertedRow = z.object({ id: z.uuid() });

interface StructureWrite<Normalized extends CanonicalValue, Response> {
  readonly span: SpanName;
  readonly operation: 'create_space' | 'create_folder' | 'create_list';
  readonly responseSchema: z.ZodType<Response>;
  readonly normalize: (input: unknown) => Normalized;
  readonly locate: (tx: Transaction, ctx: ExecutionContext, input: Normalized) => Promise<TargetChain>;
  readonly execute: (
    tx: Transaction,
    ctx: ExecutionContext,
    input: Normalized,
    chain: TargetChain,
  ) => Promise<{ readonly response: Response; readonly after: CanonicalValue }>;
}

async function writeStructure<Normalized extends CanonicalValue, Response>(
  db: Database,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
  now: Date,
  write: StructureWrite<Normalized, Response>,
): Promise<{ response: Response; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person-or-agent',
    scopes: SCOPE_OF_WRITE[write.operation],
    now,
    tokenTargets: NO_EXISTING_TARGET,
    span: write.span,
    feature: FEATURES.structure,
    operation: write.operation,
    normalize: () => write.normalize(input),
    hash: (normalized) => normalized,
    storedSchema: write.responseSchema,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request: normalized, gate, recordActivity }) => {
      const agent = await gate.authorize();
      await lockWorkspaceStructure(tx, ctx.workspaceId);
      const chain = await write.locate(tx, ctx, normalized);
      const sessionId = await agent.charge(() => Promise.resolve(chain));
      const { response, after } = await write.execute(tx, ctx, normalized, chain);
      await recordActivity({ operation: write.operation, itemId: null, before: null, after, revision: null, sessionId });
      return { stored: response, fresh: response };
    },
  });
}

export type CreatedFolder = {
  readonly id: string;
  readonly position: string;
  readonly after: { readonly id: string; readonly name: string; readonly spaceId: string; readonly parentFolderId: string | null };
};

export type CreatedList = {
  readonly id: string;
  readonly position: string;
  readonly after: { readonly id: string; readonly name: string; readonly spaceId: string; readonly folderId: string | null };
};

export async function locateFolderCreate(tx: Transaction, ctx: ExecutionContext, folder: NormalizedCreateFolder): Promise<TargetChain> {
  await assertSpaceExists(tx, ctx.workspaceId, folder.spaceId);
  const parentPath =
    folder.parentFolderId === null ? [] : await assertFolderInSpace(tx, ctx.workspaceId, folder.spaceId, folder.parentFolderId, 'parentFolderId');
  return chainFrom(folder.spaceId, parentPath, null);
}

export async function createFolderInTransaction(tx: Transaction, ctx: ExecutionContext, folder: NormalizedCreateFolder, chain: TargetChain): Promise<CreatedFolder> {
  assertCanNestFolder(chain.folderIds);
  const position = positionAfter(await lastFolderPosition(tx, ctx.workspaceId, folder.spaceId, folder.parentFolderId));
  const id = await insertFolder(tx, { workspaceId: ctx.workspaceId, spaceId: folder.spaceId, parentPath: chain.folderIds, name: folder.name, position });
  return { id, position, after: { id, name: folder.name, spaceId: folder.spaceId, parentFolderId: folder.parentFolderId } };
}

export async function locateListCreate(tx: Transaction, ctx: ExecutionContext, list: NormalizedCreateList): Promise<TargetChain> {
  await assertSpaceExists(tx, ctx.workspaceId, list.spaceId);
  const folderPath = list.folderId === null ? [] : await assertFolderInSpace(tx, ctx.workspaceId, list.spaceId, list.folderId);
  return chainFrom(list.spaceId, folderPath, null);
}

export async function createListInTransaction(
  tx: Transaction,
  ctx: ExecutionContext,
  list: NormalizedCreateList,
  responsible: ExecutionContext,
): Promise<CreatedList> {
  const position = positionAfter(await lastListPosition(tx, ctx.workspaceId, list.spaceId, list.folderId));
  const [row] = await tx
    .insert(lists)
    .values({ workspaceId: ctx.workspaceId, spaceId: list.spaceId, folderId: list.folderId, name: list.name, position })
    .returning({ id: lists.id });
  const { id } = InsertedRow.parse(row);
  const names = defaultStatuses(await writerLocale(tx, responsible));
  await tx.insert(statuses).values(names.map((status) => ({ ...status, workspaceId: ctx.workspaceId, listId: id, isDefault: true })));
  return { id, position, after: { id, name: list.name, spaceId: list.spaceId, folderId: list.folderId } };
}

export function createSpaceOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateSpaceInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<CreateSpaceResult> {
  return writeStructure(db, context, input, idempotencyKey, now, {
    span: SPAN_NAMES.spaceCreate,
    operation: CREATE_SPACE_OPERATION,
    responseSchema: CreateSpaceResponse,
    normalize: normalizeCreateSpaceInput,
    locate: () => Promise.resolve(WORKSPACE_LEVEL),
    execute: async (tx, ctx, space) => {
      const position = positionAfter(await lastSpacePosition(tx, ctx.workspaceId));
      const [row] = await tx.insert(spaces).values({ workspaceId: ctx.workspaceId, name: space.name, position }).returning({ id: spaces.id });
      const { id } = InsertedRow.parse(row);
      return { response: CreateSpaceResponse.parse({ id }), after: { id, name: space.name } };
    },
  });
}

export function createFolderOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateFolderInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<CreateFolderResult> {
  return writeStructure(db, context, input, idempotencyKey, now, {
    span: SPAN_NAMES.folderCreate,
    operation: CREATE_FOLDER_OPERATION,
    responseSchema: CreateFolderResponse,
    normalize: normalizeCreateFolderInput,
    locate: locateFolderCreate,
    execute: async (tx, ctx, folder, chain) => {
      const { id, after } = await createFolderInTransaction(tx, ctx, folder, chain);
      return { response: CreateFolderResponse.parse({ id }), after };
    },
  });
}

export function createListOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateListInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<CreateListResult> {
  return writeStructure(db, context, input, idempotencyKey, now, {
    span: SPAN_NAMES.listCreate,
    operation: CREATE_LIST_OPERATION,
    responseSchema: CreateListResponse,
    normalize: normalizeCreateListInput,
    locate: locateListCreate,
    execute: async (tx, ctx, list) => {
      const { id, after } = await createListInTransaction(tx, ctx, list, ctx);
      return { response: CreateListResponse.parse({ id }), after };
    },
  });
}
