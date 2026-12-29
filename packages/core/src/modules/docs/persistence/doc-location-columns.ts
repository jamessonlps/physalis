import { DocLocation } from '@physalis/contracts';

export interface DocLocationColumns {
  readonly spaceId: string | null;
  readonly folderId: string | null;
  readonly listId: string | null;
}

export function docLocationOf(row: DocLocationColumns): DocLocation {
  if (row.spaceId !== null) return DocLocation.parse({ kind: 'space', id: row.spaceId });
  if (row.folderId !== null) return DocLocation.parse({ kind: 'folder', id: row.folderId });
  return DocLocation.parse({ kind: 'list', id: row.listId });
}
