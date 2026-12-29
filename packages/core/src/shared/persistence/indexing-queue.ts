import { JOB_PAYLOAD_VERSION, type WorkspaceId } from '@physalis/contracts';
import { createLogger } from '@physalis/telemetry';
import type { JobQueue, JobQueueSource } from '../../queue/job-queue.ts';
import { CHUNK_EMBED, LINK_ITEM } from '../../queue/registry.ts';
import type { Transaction } from './transaction.ts';

export const INDEX_DEBOUNCE_SECONDS = 5;

export const LINK_ITEM_DEBOUNCE_SECONDS = 2;

export interface IndexingQueue {
  readonly queue: JobQueue;
  readonly debounceSeconds: number;
  readonly linkDebounceSeconds?: number;
}

export interface IndexingSource {
  readonly jobQueue: JobQueueSource;
  readonly debounceSeconds: number;
  readonly linkDebounceSeconds?: number;
}

export async function resolveIndexingQueue(source: IndexingSource | null): Promise<IndexingQueue | null> {
  if (source === null) return null;
  try {
    const queue = await source.jobQueue();
    return { queue, debounceSeconds: source.debounceSeconds, ...(source.linkDebounceSeconds === undefined ? {} : { linkDebounceSeconds: source.linkDebounceSeconds }) };
  } catch {
    return null;
  }
}

export async function enqueueIndexing(tx: Transaction, indexing: IndexingQueue | null, workspaceId: WorkspaceId, itemIds: readonly string[]): Promise<void> {
  if (indexing === null) return;
  try {
    await tx.transaction(async (savepoint) => {
      for (const itemId of new Set(itemIds)) {
        await indexing.queue.enqueueInTransaction(
          savepoint,
          CHUNK_EMBED,
          { version: JOB_PAYLOAD_VERSION, workspaceId, itemId },
          { singletonKey: itemId, startAfter: indexing.debounceSeconds },
        );
      }
    });
  } catch {
    createLogger().warn({ job_queue: CHUNK_EMBED.name }, 'indexing was not enqueued');
  }
  try {
    await tx.transaction(async (savepoint) => {
      for (const itemId of new Set(itemIds)) {
        await indexing.queue.enqueueInTransaction(
          savepoint,
          LINK_ITEM,
          { version: JOB_PAYLOAD_VERSION, workspaceId, itemId },
          { singletonKey: itemId, startAfter: indexing.linkDebounceSeconds ?? LINK_ITEM_DEBOUNCE_SECONDS },
        );
      }
    });
  } catch {
    createLogger().warn({ job_queue: LINK_ITEM.name }, 'link extraction was not enqueued');
  }
}
