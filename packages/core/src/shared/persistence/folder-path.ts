import type { Database } from '@physalis/db';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import type { TargetChain } from '../domain/agent-scope.ts';
import type { Transaction } from './transaction.ts';

export function chainFrom(spaceId: string | null, folderPath: readonly string[] | null, listId: string | null): TargetChain {
  return { spaceId, folderIds: folderPath ?? [], listId };
}

export function pathReaches(path: SQLWrapper, folderId: string): SQL {
  return sql`${path} @> array[${folderId}::uuid]`;
}

function asArray(path: SQLWrapper): SQL {
  return sql`(${path})::uuid[]`;
}

export function folderPathArchived(path: SQLWrapper): SQL {
  return sql`exists (select 1 from folders path_folder where path_folder.id = any(${asArray(path)}) and path_folder.archived_at is not null)`;
}

export function folderPathNames(path: SQLWrapper): SQL<string[]> {
  return sql<string[]>`coalesce((select array_agg(path_folder.name order by array_position(${asArray(path)}, path_folder.id)) from folders path_folder where path_folder.id = any(${asArray(path)})), '{}'::text[])`;
}

export function uuidArray(ids: readonly string[]): SQL {
  return sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}

const InsertedFolder = z.object({ id: z.uuid() });

export interface NewFolder {
  readonly workspaceId: string;
  readonly spaceId: string;
  readonly parentPath: readonly string[];
  readonly name: string;
  readonly position: string;
}

export async function insertFolder(tx: Transaction | Database, folder: NewFolder): Promise<string> {
  const parentId = folder.parentPath.at(-1) ?? null;
  const result = await tx.execute(sql`
    insert into folders (id, workspace_id, space_id, parent_folder_id, path_ids, name, position)
    select v.id, ${folder.workspaceId}::uuid, ${folder.spaceId}::uuid, ${parentId}::uuid, ${uuidArray(folder.parentPath)} || v.id, ${folder.name}, ${folder.position}
    from (select uuidv7() as id) v
    returning id`);
  return InsertedFolder.parse(result.rows[0]).id;
}
