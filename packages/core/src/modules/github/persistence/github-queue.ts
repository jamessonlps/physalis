import { JOB_PAYLOAD_VERSION, type WorkspaceId } from '@physalis/contracts';
import { createLogger } from '@physalis/telemetry';
import { GITHUB_SYNC, type JobQueue, type JobQueueSource } from '../../../queue/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

export const GITHUB_SYNC_DEBOUNCE_SECONDS = 2;

export async function resolveGithubQueue(source: JobQueueSource): Promise<JobQueue | null> {
  try {
    return await source();
  } catch {
    return null;
  }
}

export async function enqueueGithubSync(tx: Transaction, queue: JobQueue | null, workspaceId: WorkspaceId): Promise<void> {
  if (queue === null) return;
  try {
    await tx.transaction(async (savepoint) => {
      await queue.enqueueInTransaction(
        savepoint,
        GITHUB_SYNC,
        { version: JOB_PAYLOAD_VERSION, workspaceId },
        { singletonKey: workspaceId, startAfter: GITHUB_SYNC_DEBOUNCE_SECONDS },
      );
    });
  } catch {
    createLogger().warn({ job_queue: GITHUB_SYNC.name }, 'github sync was not enqueued');
  }
}
