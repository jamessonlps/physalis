import { DOC_VERSION_FULL_RETENTION_DAYS, DOC_VERSION_PRUNE_BATCH_SIZE, DocVersionVia, WorkspaceId } from '@physalis/contracts';
import { docOperations, docVersionAuthors, docVersions, items, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { selectPrunableVersions } from '../domain/doc-versions.ts';
import { FEATURES, inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { databaseNow } from './doc-version-capture.ts';

function prunableVersions(workspaceId: WorkspaceId | null) {
  const workspace = workspaceId === null ? sql`true` : sql`v.workspace_id = ${workspaceId}`;
  return sql`
    select v.workspace_id, v.doc_item_id
    from (
      select v.workspace_id, v.doc_item_id, v.id, v.via, v.created_at,
        row_number() over (
          partition by v.workspace_id, v.doc_item_id, (v.via = 'editor'), date_trunc('day', v.created_at at time zone 'UTC')
          order by v.seq desc
        ) as rank_in_day,
        lead(v.via) over (partition by v.workspace_id, v.doc_item_id order by v.seq) as next_via
      from ${docVersions} v
      where ${workspace}
        and (v.workspace_id, v.doc_item_id) in (
          select o.workspace_id, o.doc_item_id
          from ${docVersions} o
          where o.via = 'editor'
            and o.created_at < now() - make_interval(days => ${DOC_VERSION_FULL_RETENTION_DAYS})
            and ${workspaceId === null ? sql`true` : sql`o.workspace_id = ${workspaceId}`}
          group by o.workspace_id, o.doc_item_id, date_trunc('day', o.created_at at time zone 'UTC')
          having count(*) > 1
        )
    ) v
    where v.via = 'editor'
      and v.created_at < now() - make_interval(days => ${DOC_VERSION_FULL_RETENTION_DAYS})
      and v.rank_in_day > 1
      and v.next_via is not null
      and v.next_via not in ('mcp', 'brain', 'restore', 'undo')
      and not exists (select 1 from ${docVersions} r where r.workspace_id = v.workspace_id and r.restored_from_version_id = v.id)
      and not exists (
        select 1 from ${docOperations} p
        where p.workspace_id = v.workspace_id and p.doc_item_id = v.doc_item_id and p.kind = 'restore'
          and p.applied_at is null and p.error_code is null and p.payload ->> 'versionId' = v.id::text
      )`;
}

const WorkspaceRow = z.object({ workspace_id: WorkspaceId });
const DocRow = z.object({ doc_item_id: z.uuid() });
const CandidateRow = z.object({ id: z.uuid(), seq: z.int().min(1), via: DocVersionVia, createdAt: z.date(), restoredTo: z.boolean(), pendingRestore: z.boolean() });

export async function workspacesWithPrunableDocVersions(db: Database): Promise<WorkspaceId[]> {
  const result = await inTransaction(db, (tx) => tx.execute(sql`select distinct workspace_id from (${prunableVersions(null)}) p order by workspace_id`));
  return result.rows.map((row) => WorkspaceRow.parse(row).workspace_id);
}

export async function pruneDoc(tx: Transaction, workspaceId: WorkspaceId, docItemId: string, batchSize: number): Promise<boolean> {
  const [locked] = await tx
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, docItemId)))
    .for('no key update', { of: items, skipLocked: true });
  if (locked === undefined) return false;
  const now = await databaseNow(tx);
  const rows = await tx
    .select({
      id: docVersions.id,
      seq: docVersions.seq,
      via: docVersions.via,
      createdAt: docVersions.createdAt,
      restoredTo: sql<boolean>`exists (select 1 from doc_versions r where r.workspace_id = doc_versions.workspace_id and r.restored_from_version_id = doc_versions.id)`,
      pendingRestore: sql<boolean>`exists (select 1 from ${docOperations} p where p.workspace_id = doc_versions.workspace_id and p.doc_item_id = doc_versions.doc_item_id and p.kind = 'restore' and p.applied_at is null and p.error_code is null and p.payload ->> 'versionId' = doc_versions.id::text)`,
    })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, workspaceId), eq(docVersions.docItemId, docItemId)))
    .orderBy(asc(docVersions.seq));
  const prunable = selectPrunableVersions(
    rows.map((row) => {
      const parsed = CandidateRow.parse(row);
      return { id: parsed.id, seq: parsed.seq, via: parsed.via, createdAt: parsed.createdAt, protected: parsed.restoredTo || parsed.pendingRestore };
    }),
    now,
  );
  for (let start = 0; start < prunable.length; start += batchSize) {
    const batch = prunable.slice(start, start + batchSize);
    await tx.delete(docVersionAuthors).where(and(eq(docVersionAuthors.workspaceId, workspaceId), inArray(docVersionAuthors.versionId, batch)));
    await tx.delete(docVersions).where(and(eq(docVersions.workspaceId, workspaceId), inArray(docVersions.id, batch)));
  }
  return true;
}

export async function pruneDocVersions(
  db: Database,
  workspaceId: string,
  options: { readonly batchSize?: number } = {},
): Promise<{ readonly pruned: number; readonly skipped: number }> {
  const workspace = WorkspaceId.parse(workspaceId);
  const size = options.batchSize ?? DOC_VERSION_PRUNE_BATCH_SIZE;
  return withSpan(SPAN_NAMES.docVersionPrune, { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.docs }, async () => {
    const found = await inTransaction(db, (tx) => tx.execute(sql`select distinct doc_item_id from (${prunableVersions(workspace)}) p order by doc_item_id`));
    let pruned = 0;
    let skipped = 0;
    for (const row of found.rows) {
      const docItemId = DocRow.parse(row).doc_item_id;
      if (await inTransaction(db, (tx) => pruneDoc(tx, workspace, docItemId, size))) pruned += 1;
      else skipped += 1;
    }
    return { pruned, skipped };
  });
}
