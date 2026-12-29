import { WorkspaceId } from '@physalis/contracts';
import type { Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { StorageFailure } from '../../../shared/domain/index.ts';
import type { EmbeddingPort } from './embedding-port.ts';
import { syncEmbeddingSpaces, type SyncedSpaces } from './embedding-spaces.ts';
import { FILE_OWNERS_FROM, indexFile } from './file-indexing.ts';
import type { IndexOutcome } from './indexing.ts';
import { errorTypeOf } from '../../../shared/persistence/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import { EXTRACT } from '../../../queue/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { ObjectStorage } from '../../files/index.ts';

export const EXTRACT_BATCH_SIZE = 5;

const FileIds = z.array(z.object({ id: z.uuid() }));

export async function lateFiles(db: Database, workspaceId: string, synced: SyncedSpaces): Promise<string[]> {
  const result = await db.execute(sql`
    select f.item_id as id
    from files f
    join items fi on fi.workspace_id = f.workspace_id and fi.id = f.item_id and fi.deleted_at is null
    left join projection_state ps on ps.workspace_id = f.workspace_id and ps.item_id = f.item_id and ps.projection = 'chunks'
    cross join lateral (
      select count(*)::int as owners, coalesce(bool_or(s.ai_policy = 'local_only'), false) as local_only
      ${FILE_OWNERS_FROM}
      where a.workspace_id = f.workspace_id and a.file_item_id = f.item_id and a.deleted_at is null
    ) own
    where f.workspace_id = ${workspaceId}
      and f.state = 'available'
      and own.owners > 0
      and (
        ps.item_id is null
        or ps.published_generation is null
        or ps.published_generation < ps.desired_generation
        or (
          select c.embedding_space_id from chunks c
          where c.workspace_id = f.workspace_id and c.item_id = f.item_id
          order by c.generation desc, c.ordinal
          limit 1
        ) is distinct from (
          case when own.local_only then ${synced.localId}::uuid else coalesce(${synced.cloudId}::uuid, ${synced.localId}::uuid) end
        )
      )
    order by f.created_at, f.item_id
    limit ${EXTRACT_BATCH_SIZE}
  `);
  return FileIds.parse(result.rows).map((row) => row.id);
}

function errorCodeOf(error: unknown): string {
  if (error instanceof StorageFailure) return error.kind;
  const coded = z.object({ code: z.string() }).safeParse(error);
  return coded.success ? coded.data.code : errorTypeOf(error);
}

export interface ExtractWorkspaceOptions {
  readonly embedding?: EmbeddingPort | undefined;
  readonly log: JobLog;
  readonly signal?: AbortSignal | undefined;
}

export interface ExtractWorkspaceResult {
  readonly late: number;
  readonly outcomes: readonly IndexOutcome[];
}

export function extractWorkspace(db: Database, storage: ObjectStorage, workspaceId: string, options: ExtractWorkspaceOptions): Promise<ExtractWorkspaceResult> {
  return withSpan(SPAN_NAMES.extractRun, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    const synced = await syncEmbeddingSpaces(db, workspaceId, options.embedding?.spaces ?? { cloud: null, local: null });
    const late = await lateFiles(db, workspaceId, synced);
    span.setAttribute(ATTRIBUTES.extractFileCount, late.length);
    const outcomes: IndexOutcome[] = [];
    for (const fileId of late) {
      if (options.signal?.aborted === true) break;
      try {
        const outcome = await indexFile(db, storage, workspaceId, fileId, { embedding: options.embedding });
        outcomes.push(outcome);
        if (outcome === 'deferred') break;
      } catch (error) {
        options.log.warn({ job_queue: EXTRACT.name, error_code: errorCodeOf(error) }, 'file extraction stopped');
        break;
      }
    }
    return { late: late.length, outcomes };
  });
}

const WorkspaceRow = z.object({ workspaceId: WorkspaceId });

export async function workspacesWithExtractableFiles(db: Database): Promise<WorkspaceId[]> {
  const result = await db.execute(sql`
    select distinct f.workspace_id as "workspaceId"
    from files f
    join items fi on fi.workspace_id = f.workspace_id and fi.id = f.item_id and fi.deleted_at is null
    where f.state = 'available'
      and exists (
        select 1
        from attachments a
        join items o on o.workspace_id = a.workspace_id and o.id = a.owner_item_id and o.deleted_at is null
        where a.workspace_id = f.workspace_id and a.file_item_id = f.item_id and a.deleted_at is null
      )
    order by f.workspace_id
  `);
  return result.rows.map((row) => WorkspaceRow.parse(row).workspaceId);
}
