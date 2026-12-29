import { WorkspaceId } from '@physalis/contracts';
import { attachments, chunks, files, items, projectionState, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan, NO_SESSION } from '@physalis/telemetry';
import { and, asc, eq, inArray, lt, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { ObjectStorage } from './storage/object-storage.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export const FILE_PENDING_TTL_DEFAULT_MINUTES = 360;
export const FILE_DETACHED_RETENTION_DAYS = 30;
export const FILE_CLEANUP_BATCH_SIZE = 20;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface FileCleanupResult {
  readonly removed: number;
  readonly failed: number;
}

function eligible(now: Date, ttlMinutes: number, detachedRetentionDays: number = FILE_DETACHED_RETENTION_DAYS): SQL {
  const cutoff = new Date(now.getTime() - ttlMinutes * MINUTE_MS);
  const detachedCutoff = new Date(now.getTime() - detachedRetentionDays * DAY_MS);
  const neverAttached = sql`not exists (select 1 from ${attachments} where ${attachments.workspaceId} = ${files.workspaceId} and ${attachments.fileItemId} = ${files.itemId})`;
  const hasDetached = sql`exists (select 1 from ${attachments} where ${attachments.workspaceId} = ${files.workspaceId} and ${attachments.fileItemId} = ${files.itemId} and ${attachments.deletedAt} is not null)`;
  const noRecentOrActiveLink = sql`not exists (select 1 from ${attachments} where ${attachments.workspaceId} = ${files.workspaceId} and ${attachments.fileItemId} = ${files.itemId} and (${attachments.deletedAt} is null or ${attachments.deletedAt} >= ${detachedCutoff}))`;
  return sql`(${or(
    and(eq(files.state, 'pending'), lt(files.createdAt, cutoff)),
    eq(files.state, 'deleted'),
    and(eq(files.state, 'available'), lt(files.availableAt, cutoff), neverAttached),
    and(eq(files.state, 'available'), hasDetached, noRecentOrActiveLink),
  )})`;
}

const Picked = z.object({ id: z.uuid(), key: z.string() });

async function cleanBatch(
  db: Database,
  storage: ObjectStorage,
  workspaceId: WorkspaceId,
  now: Date,
  ttlMinutes: number,
  skip: readonly string[],
): Promise<{ picked: number; removed: number; failed: readonly string[] }> {
  return inTransaction(db, async (tx) => {
    const notSkipped = skip.length === 0 ? undefined : notInArray(files.itemId, [...skip]);
    const locked = await tx
      .select({ id: files.itemId })
      .from(files)
      .where(and(eq(files.workspaceId, workspaceId), eligible(now, ttlMinutes), notSkipped))
      .orderBy(asc(files.createdAt), asc(files.itemId))
      .limit(FILE_CLEANUP_BATCH_SIZE)
      .for('update', { skipLocked: true });
    if (locked.length === 0) return { picked: 0, removed: 0, failed: [] };
    const ids = locked.map((row) => row.id);
    const confirmed = (
      await tx
        .select({ id: files.itemId, key: files.storageKey })
        .from(files)
        .where(and(eq(files.workspaceId, workspaceId), inArray(files.itemId, ids), eligible(now, ttlMinutes)))
    ).map((row) => Picked.parse(row));
    const done: string[] = [];
    const failed: string[] = [];
    for (const file of confirmed) {
      try {
        await storage.remove(file.key);
        done.push(file.id);
      } catch {
        failed.push(file.id);
      }
    }
    if (done.length > 0) {
      await tx.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.id, done))).for('update');
      await tx.delete(chunks).where(and(eq(chunks.workspaceId, workspaceId), inArray(chunks.itemId, done)));
      await tx.delete(projectionState).where(and(eq(projectionState.workspaceId, workspaceId), inArray(projectionState.itemId, done)));
      await tx.delete(attachments).where(and(eq(attachments.workspaceId, workspaceId), inArray(attachments.fileItemId, done), sql`${attachments.deletedAt} is not null`));
      await tx.delete(files).where(and(eq(files.workspaceId, workspaceId), inArray(files.itemId, done)));
      await tx.delete(items).where(and(eq(items.workspaceId, workspaceId), inArray(items.id, done)));
    }
    return { picked: locked.length, removed: done.length, failed };
  });
}

export async function cleanupFiles(
  db: Database,
  storage: ObjectStorage,
  workspaceId: string,
  now: Date,
  ttlMinutes: number = FILE_PENDING_TTL_DEFAULT_MINUTES,
): Promise<FileCleanupResult> {
  const workspace = WorkspaceId.parse(workspaceId);
  return withSpan(SPAN_NAMES.fileCleanup, { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.attachments }, async (span) => {
    const failedIds = new Set<string>();
    let removed = 0;
    for (;;) {
      const batch = await cleanBatch(db, storage, workspace, now, ttlMinutes, [...failedIds]);
      removed += batch.removed;
      for (const id of batch.failed) failedIds.add(id);
      if (batch.picked < FILE_CLEANUP_BATCH_SIZE) break;
    }
    span.setAttribute(ATTRIBUTES.fileCleanupRemovedCount, removed);
    span.setAttribute(ATTRIBUTES.fileCleanupFailedCount, failedIds.size);
    return { removed, failed: failedIds.size };
  });
}

const WorkspaceRow = z.object({ workspaceId: WorkspaceId });

export async function workspacesWithCleanableFiles(db: Database, now: Date, ttlMinutes: number = FILE_PENDING_TTL_DEFAULT_MINUTES): Promise<WorkspaceId[]> {
  const rows = await inTransaction(db, (tx) =>
    tx.selectDistinct({ workspaceId: files.workspaceId }).from(files).where(eligible(now, ttlMinutes)).orderBy(asc(files.workspaceId)),
  );
  return rows.map((row) => WorkspaceRow.parse(row).workspaceId);
}

export class FileCleanupError extends Error {
  override readonly name = 'FileCleanupError';

  constructor() {
    super('files did not go out in this attempt');
  }
}
