import { WorkspaceId } from '@physalis/contracts';
import { items, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { EmbeddingPort } from './embedding-port.ts';
import { syncEmbeddingSpaces, type SyncedSpaces } from './embedding-spaces.ts';
import { indexItem, type IndexOutcome } from './indexing.ts';
import type { JobLog } from '../../../queue/index.ts';
import { errorTypeOf } from '../../../shared/persistence/index.ts';
import { REINDEX } from '../../../queue/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';

export const SWEEP_BATCH_SIZE = 25;

const ItemIds = z.array(z.object({ id: z.uuid() }));

export async function staleItems(db: Database, workspaceId: string, synced: SyncedSpaces): Promise<string[]> {
  const result = await db.execute(sql`
    select i.id
    from items i
    left join tasks t on t.workspace_id = i.workspace_id and t.item_id = i.id
    left join lists tl on tl.workspace_id = t.workspace_id and tl.id = t.list_id
    left join docs d on d.workspace_id = i.workspace_id and d.item_id = i.id
    left join folders df on df.workspace_id = d.workspace_id and df.id = d.folder_id
    left join lists dl on dl.workspace_id = d.workspace_id and dl.id = d.list_id
    left join spaces s on s.workspace_id = i.workspace_id and s.id = coalesce(tl.space_id, d.space_id, df.space_id, dl.space_id)
    left join projection_state ps on ps.workspace_id = i.workspace_id and ps.item_id = i.id and ps.projection = 'chunks'
    where i.workspace_id = ${workspaceId}
      and i.type in ('task', 'doc')
      and i.deleted_at is null
      and i.archived_at is null
      and (
        ps.item_id is null
        or ps.published_generation is null
        or ps.published_generation < ps.desired_generation
        or ps.published_revision < case when i.type = 'task' then i.revision else d.projection_revision end
        or (i.type = 'doc' and i.updated_at > ps.published_at)
        or (
          select c.embedding_space_id from chunks c
          where c.workspace_id = i.workspace_id and c.item_id = i.id
          order by c.generation desc, c.ordinal
          limit 1
        ) is distinct from (
          case when s.ai_policy = 'local_only' then ${synced.localId}::uuid else coalesce(${synced.cloudId}::uuid, ${synced.localId}::uuid) end
        )
        or exists (
          select 1 from comments c
          where c.workspace_id = i.workspace_id and c.item_id = i.id
            and greatest(c.created_at, c.edited_at, c.deleted_at) > ps.published_at
        )
      )
    order by i.id
    limit ${SWEEP_BATCH_SIZE}
  `);
  return ItemIds.parse(result.rows).map((row) => row.id);
}

function errorCodeOf(error: unknown): string {
  const coded = z.object({ code: z.string() }).safeParse(error);
  return coded.success ? coded.data.code : errorTypeOf(error);
}

export interface ReindexOptions {
  readonly embedding?: EmbeddingPort | undefined;
  readonly log: JobLog;
}

export interface ReindexResult {
  readonly stale: number;
  readonly outcomes: readonly IndexOutcome[];
}

export function reindexWorkspace(db: Database, workspaceId: string, options: ReindexOptions): Promise<ReindexResult> {
  return withSpan(SPAN_NAMES.indexSweep, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    const synced = await syncEmbeddingSpaces(db, workspaceId, options.embedding?.spaces ?? { cloud: null, local: null });
    const stale = await staleItems(db, workspaceId, synced);
    span.setAttribute(ATTRIBUTES.indexStaleCount, stale.length);
    const outcomes: IndexOutcome[] = [];
    for (const itemId of stale) {
      try {
        const outcome = await indexItem(db, workspaceId, itemId, { embedding: options.embedding });
        outcomes.push(outcome);
        if (outcome === 'deferred') break;
      } catch (error) {
        options.log.warn({ job_queue: REINDEX.name, error_code: errorCodeOf(error) }, 'indexing sweep stopped');
        break;
      }
    }
    return { stale: stale.length, outcomes };
  });
}

export async function workspacesToReindex(db: Database): Promise<WorkspaceId[]> {
  const rows = await db
    .selectDistinct({ workspaceId: items.workspaceId })
    .from(items)
    .where(and(inArray(items.type, ['task', 'doc']), isNull(items.deletedAt)))
    .orderBy(items.workspaceId);
  return rows.map((row) => WorkspaceId.parse(row.workspaceId));
}
