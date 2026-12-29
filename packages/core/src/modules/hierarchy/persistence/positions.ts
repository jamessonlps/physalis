import type { FolderId, SpaceId, WorkspaceId } from '@physalis/contracts';
import { folders, lists, spaces } from '@physalis/db';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { comparePositioned, keyBetween, planRebalanceInOrder, positionAfter, positionBetween, type NeighborPlacement, type Positioned } from '../../../shared/domain/index.ts';
import { uuidArray, type Transaction } from '../../../shared/persistence/index.ts';

const LastPosition = z.object({ last: z.string().nullable() });

export async function lastSpacePosition(tx: Transaction, workspaceId: WorkspaceId): Promise<string | null> {
  const rows = await tx
    .select({ last: sql<string | null>`max(${spaces.position})` })
    .from(spaces)
    .where(eq(spaces.workspaceId, workspaceId));
  return LastPosition.parse(rows[0]).last;
}

export async function lastFolderPosition(
  tx: Transaction,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  parentFolderId: FolderId | null,
): Promise<string | null> {
  const rows = await tx
    .select({ last: sql<string | null>`max(${folders.position})` })
    .from(folders)
    .where(
      and(
        eq(folders.workspaceId, workspaceId),
        eq(folders.spaceId, spaceId),
        parentFolderId === null ? isNull(folders.parentFolderId) : eq(folders.parentFolderId, parentFolderId),
      ),
    );
  return LastPosition.parse(rows[0]).last;
}

export async function lastListPosition(
  tx: Transaction,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
  folderId: FolderId | null,
): Promise<string | null> {
  const rows = await tx
    .select({ last: sql<string | null>`max(${lists.position})` })
    .from(lists)
    .where(
      and(
        eq(lists.workspaceId, workspaceId),
        eq(lists.spaceId, spaceId),
        folderId === null ? isNull(lists.folderId) : eq(lists.folderId, folderId),
      ),
    );
  return LastPosition.parse(rows[0]).last;
}

export interface PositionGroup {
  readonly table: 'spaces' | 'folders' | 'lists' | 'docs';
  readonly idColumn: 'id' | 'item_id';
  readonly where: SQL;
}

export function spaceGroup(workspaceId: WorkspaceId): PositionGroup {
  return { table: 'spaces', idColumn: 'id', where: eq(spaces.workspaceId, workspaceId) };
}

export function folderGroup(workspaceId: WorkspaceId, spaceId: SpaceId, parentFolderId: FolderId | null): PositionGroup {
  return {
    table: 'folders',
    idColumn: 'id',
    where: sql`${and(eq(folders.workspaceId, workspaceId), eq(folders.spaceId, spaceId), parentFolderId === null ? isNull(folders.parentFolderId) : eq(folders.parentFolderId, parentFolderId))}`,
  };
}

export function listGroup(workspaceId: WorkspaceId, spaceId: SpaceId, folderId: FolderId | null): PositionGroup {
  return {
    table: 'lists',
    idColumn: 'id',
    where: sql`${and(eq(lists.workspaceId, workspaceId), eq(lists.spaceId, spaceId), folderId === null ? isNull(lists.folderId) : eq(lists.folderId, folderId))}`,
  };
}

const GroupRow = z.object({ id: z.uuid(), position: z.string() });
const GroupLast = z.object({ last: z.string().nullable() });

async function lastGroupPosition(tx: Transaction, group: PositionGroup): Promise<string | null> {
  const result = await tx.execute(sql`select max(position) as last from ${sql.identifier(group.table)} where ${group.where}`);
  return GroupLast.parse(result.rows[0]).last;
}

async function rebalanceGroup(tx: Transaction, group: PositionGroup): Promise<void> {
  const table = sql.identifier(group.table);
  const id = sql.identifier(group.idColumn);
  const result = await tx.execute(sql`select ${id} as id, position from ${table} where ${group.where} order by ${id} for no key update`);
  const updates = planRebalanceInOrder(z.array(GroupRow).parse(result.rows), comparePositioned);
  const values = sql.join(
    updates.map((update) => sql`(${update.id}::uuid, ${update.position}::text)`),
    sql`, `,
  );
  await tx.execute(sql`update ${table} set position = moved.position from (values ${values}) as moved(id, position) where ${group.where} and ${table}.${id} = moved.id`);
}

export async function groupEndPosition(tx: Transaction, group: PositionGroup): Promise<string> {
  const atEnd = keyBetween(await lastGroupPosition(tx, group), null);
  if (atEnd !== null) return atEnd;
  await rebalanceGroup(tx, group);
  return positionAfter(await lastGroupPosition(tx, group));
}

export async function groupPlacedPosition(tx: Transaction, group: PositionGroup, placement: NeighborPlacement): Promise<string> {
  const { lower, upper } = placement;
  if (upper === null) return groupEndPosition(tx, group);
  const key = keyBetween(lower?.position ?? null, upper.position);
  if (key !== null) return key;
  await rebalanceGroup(tx, group);
  const ids = [upper.id, ...(lower === null ? [] : [lower.id])];
  const id = sql.identifier(group.idColumn);
  const result = await tx.execute(sql`select ${id} as id, position from ${sql.identifier(group.table)} where ${group.where} and ${id} = any(${uuidArray(ids)})`);
  const positions = new Map(z.array(GroupRow).parse(result.rows).map((row) => [row.id, row.position]));
  const reread = (neighbor: Positioned) => z.string().parse(positions.get(neighbor.id));
  return positionBetween(lower === null ? null : reread(lower), reread(upper));
}
