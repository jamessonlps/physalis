import type { Database } from '@physalis/db';
import type { JobQueueSource } from '../../queue/job-queue.ts';
import type { SecretsKey } from '../domain/index.ts';
import type { IndexingSource } from './indexing-queue.ts';

export interface CoreDeps {
  readonly db: Database;
  readonly jobQueue: JobQueueSource;
  readonly indexing: IndexingSource;
  readonly secretsKey: SecretsKey | undefined;
}
