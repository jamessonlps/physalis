import { TRASH_ERROR_CODES, validation, type ExecutionContext } from '@physalis/contracts';
import { docs, folders, items, lists, tasks } from '@physalis/db';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { TargetChain } from '../domain/agent-scope.ts';
import { DomainFailure } from '../domain/errors.ts';
import type { NormalizedItemSource } from '../domain/item-source.ts';
import { assertAgentDestination, type AgentWrite } from './agent-gate.ts';
import { chainFrom } from './folder-path.ts';
import type { Transaction } from './transaction.ts';

export interface SourcedItem {
  readonly id: string;
  readonly ref: string;
  readonly revision: number;
  readonly type: 'task' | 'doc';
  readonly archived: boolean;
  readonly trashed: boolean;
}

const SourcedRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  revision: z.int(),
  type: z.enum(['task', 'doc']),
  archivedAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
});

export async function findItemBySource(
  tx: Transaction,
  ctx: ExecutionContext,
  source: NormalizedItemSource,
): Promise<SourcedItem | undefined> {
  const [row] = await tx
    .select({
      id: items.id,
      ref: items.ref,
      revision: items.revision,
      type: items.type,
      archivedAt: items.archivedAt,
      deletedAt: items.deletedAt,
    })
    .from(items)
    .where(
      and(
        eq(items.workspaceId, ctx.workspaceId),
        eq(items.source, source.system),
        eq(items.sourceAccount, source.account),
        eq(items.sourceExternalId, source.externalId),
      ),
    );
  if (row === undefined) return undefined;
  const found = SourcedRow.parse(row);
  const trashed = found.deletedAt !== null;
  return { id: found.id, ref: found.ref, revision: found.revision, type: found.type, archived: !trashed && found.archivedAt !== null, trashed };
}

const Place = z.object({ spaceId: z.uuid().nullable(), folderPath: z.array(z.uuid()).nullable(), listId: z.uuid().nullable() });

export async function chainOfItem(tx: Transaction, ctx: ExecutionContext, item: { readonly id: string; readonly type: 'task' | 'doc' }): Promise<TargetChain> {
  if (item.type === 'task') {
    const [row] = await tx
      .select({ spaceId: lists.spaceId, folderPath: folders.pathIds, listId: lists.id })
      .from(tasks)
      .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
      .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, item.id)));
    const place = Place.parse(row);
    return chainFrom(place.spaceId, place.folderPath, place.listId);
  }
  const [row] = await tx
    .select({
      docSpaceId: docs.spaceId,
      docListId: docs.listId,
      folderSpaceId: folders.spaceId,
      folderPath: folders.pathIds,
      listSpaceId: lists.spaceId,
    })
    .from(docs)
    .leftJoin(lists, and(eq(lists.workspaceId, docs.workspaceId), eq(lists.id, docs.listId)))
    .leftJoin(folders, and(eq(folders.workspaceId, docs.workspaceId), eq(folders.id, sql`coalesce(${docs.folderId}, ${lists.folderId})`)))
    .where(and(eq(docs.workspaceId, ctx.workspaceId), eq(docs.itemId, item.id)));
  const found = z
    .object({
      docSpaceId: z.uuid().nullable(),
      docListId: z.uuid().nullable(),
      folderSpaceId: z.uuid().nullable(),
      folderPath: z.array(z.uuid()).nullable(),
      listSpaceId: z.uuid().nullable(),
    })
    .parse(row);
  return chainFrom(found.docSpaceId ?? found.folderSpaceId ?? found.listSpaceId, found.folderPath, found.docListId);
}

export async function findDuplicate(
  tx: Transaction,
  ctx: ExecutionContext,
  write: AgentWrite | null,
  source: NormalizedItemSource,
  expected: 'task' | 'doc',
  requested: TargetChain,
): Promise<SourcedItem | null> {
  const existing = await findItemBySource(tx, ctx, source);
  if (existing === undefined) return null;
  await assertAgentDestination(tx, write, [requested, await chainOfItem(tx, ctx, existing)]);
  if (existing.type !== expected) throw new DomainFailure(validation([{ path: ['source'], code: 'source_in_use' }]));
  if (existing.trashed) throw new DomainFailure(validation([{ path: ['source'], code: TRASH_ERROR_CODES.sourceInTrash }]));
  if (existing.archived) throw new DomainFailure(validation([{ path: ['source'], code: 'source_archived' }]));
  return existing;
}

export function sourceColumns(source: NormalizedItemSource | null) {
  return {
    source: source?.system ?? null,
    sourceAccount: source?.account ?? null,
    sourceExternalId: source?.externalId ?? null,
  };
}
