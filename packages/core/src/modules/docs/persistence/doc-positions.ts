import type { DocLocation, WorkspaceId } from '@physalis/contracts';
import { docs } from '@physalis/db';
import { and, eq, sql } from 'drizzle-orm';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { groupEndPosition, type PositionGroup } from '../../hierarchy/index.ts';

export function docGroup(workspaceId: WorkspaceId, place: DocLocation): PositionGroup {
  const column = { space: docs.spaceId, folder: docs.folderId, list: docs.listId }[place.kind];
  return { table: 'docs', idColumn: 'item_id', where: sql`${and(eq(docs.workspaceId, workspaceId), eq(column, place.id))}` };
}

export function docEndPosition(tx: Transaction, workspaceId: WorkspaceId, place: DocLocation): Promise<string> {
  return groupEndPosition(tx, docGroup(workspaceId, place));
}
