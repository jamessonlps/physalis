import type { WorkspaceId } from '@physalis/contracts';
import { folders, lists, spaces } from '@physalis/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { uuidArray, type Transaction } from '../../../shared/persistence/index.ts';
import type { NamedPlace, PlaceNames } from '../domain/list-path.ts';

const ListRow = z.object({ id: z.uuid(), name: z.string(), spaceId: z.uuid(), folderId: z.uuid().nullable() });
const FolderRow = z.object({ id: z.uuid(), name: z.string(), spaceId: z.uuid(), pathIds: z.array(z.uuid()) });
const SpaceRow = z.object({ id: z.uuid(), name: z.string() });

export async function readPlaceNames(tx: Transaction, workspaceId: WorkspaceId, places: readonly NamedPlace[]): Promise<PlaceNames> {
  if (places.length === 0) return { spaces: new Map(), folders: new Map(), lists: new Map() };
  const idsOf = (kind: NamedPlace['kind']) => [...new Set(places.filter((place) => place.kind === kind).map((place) => place.id))];
  const listIds = idsOf('list');
  const listRows = listIds.length === 0 ? [] : await tx.select({ id: lists.id, name: lists.name, spaceId: lists.spaceId, folderId: lists.folderId }).from(lists).where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, listIds)));
  const listed = listRows.map((row) => ListRow.parse(row));
  const folderIds = [...new Set([...idsOf('folder'), ...listed.flatMap((list) => (list.folderId === null ? [] : [list.folderId]))])];
  const folderRows =
    folderIds.length === 0
      ? []
      : await tx
          .select({ id: folders.id, name: folders.name, spaceId: folders.spaceId, pathIds: folders.pathIds })
          .from(folders)
          .where(
            and(
              eq(folders.workspaceId, workspaceId),
              sql`${folders.id} in (select unnest(named.path_ids) from folders as named where named.workspace_id = ${workspaceId}::uuid and named.id = any(${uuidArray(folderIds)}))`,
            ),
          );
  const foldered = folderRows.map((row) => FolderRow.parse(row));
  const spaceIds = [...new Set([...idsOf('space'), ...listed.map((list) => list.spaceId), ...foldered.map((folder) => folder.spaceId)])];
  const spaceRows = await tx.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, spaceIds)));
  return {
    spaces: new Map(spaceRows.map((row) => SpaceRow.parse(row)).map((row) => [row.id, row.name])),
    folders: new Map(foldered.map((row) => [row.id, { name: row.name, spaceId: row.spaceId, pathIds: row.pathIds }])),
    lists: new Map(listed.map((row) => [row.id, { name: row.name, spaceId: row.spaceId, folderId: row.folderId }])),
  };
}
