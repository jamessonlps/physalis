import { createConnection, type ConnectionOptions, type Database } from '@physalis/db';
import type { ApiCore, BackupOps } from './api-core.ts';
import { createAgentsCore } from './modules/agents/index.ts';
import { createAiCore } from './modules/ai/index.ts';
import { createBackupCore, createBackupOpsCore } from './modules/backup/index.ts';
import { createBrainCore, type EmbeddingPortFactory } from './modules/brain/index.ts';
import { createChatCore } from './modules/chat/index.ts';
import { createDocsCore } from './modules/docs/index.ts';
import { createFilesCore, createObjectStorage, type StorageConfig } from './modules/files/index.ts';
import { createGithubCore } from './modules/github/index.ts';
import { createHierarchyCore } from './modules/hierarchy/index.ts';
import { createIdentityCore } from './modules/identity/index.ts';
import { createRemindersCore } from './modules/reminders/index.ts';
import { createTaskContentCore } from './modules/task-content/index.ts';
import { createTasksCore } from './modules/tasks/index.ts';
import { lazyJobQueue, type JobQueue, type JobQueueSource } from './queue/index.ts';
import type { ChangeFeed, SecretsKey } from './shared/domain/index.ts';
import { createChangeFeed, createSystemCore, INDEX_DEBOUNCE_SECONDS, type CoreDeps } from './shared/persistence/index.ts';

export interface CoreOptions {
  readonly jobQueue?: JobQueue | JobQueueSource;
  readonly storage?: StorageConfig;
  readonly indexDebounceSeconds?: number;
  readonly linkDebounceSeconds?: number;
  readonly queryEmbedding?: EmbeddingPortFactory;
  readonly searchSemanticTimeoutMs?: number;
  readonly changeFeed?: ChangeFeed;
  readonly secretsKey?: SecretsKey;
}

export class MissingJobQueueError extends Error {
  override readonly name = 'MissingJobQueueError';

  constructor() {
    super('the core was created without the job queue');
  }
}

function jobQueueSource(jobQueue: CoreOptions['jobQueue']): JobQueueSource {
  if (jobQueue === undefined) return () => Promise.reject(new MissingJobQueueError());
  if (typeof jobQueue === 'function') return jobQueue;
  return () => Promise.resolve(jobQueue);
}

export function createCore(db: Database, options: CoreOptions = {}): ApiCore {
  const jobQueue = jobQueueSource(options.jobQueue);
  const deps: CoreDeps = {
    db,
    jobQueue,
    indexing: {
      jobQueue,
      debounceSeconds: options.indexDebounceSeconds ?? INDEX_DEBOUNCE_SECONDS,
      ...(options.linkDebounceSeconds === undefined ? {} : { linkDebounceSeconds: options.linkDebounceSeconds }),
    },
    secretsKey: options.secretsKey,
  };
  const storage = options.storage === undefined ? undefined : createObjectStorage(options.storage);
  return {
    ...createSystemCore({ db, changeFeed: options.changeFeed }),
    ...createIdentityCore(deps),
    ...createHierarchyCore(deps),
    ...createTasksCore(deps),
    ...createTaskContentCore(deps),
    ...createRemindersCore(deps),
    ...createFilesCore({ db, storage }),
    ...createAiCore(deps),
    ...createDocsCore(deps),
    ...createBrainCore({ db, queryEmbedding: options.queryEmbedding, searchSemanticTimeoutMs: options.searchSemanticTimeoutMs }),
    ...createChatCore(deps),
    ...createBackupCore(deps),
    ...createAgentsCore({ ...deps, storage }),
    ...createGithubCore(deps),
  };
}

export function createBackupOps(db: Database): BackupOps {
  return createBackupOpsCore({ db });
}

export interface OpenedCore {
  readonly core: ApiCore;
  close(): Promise<void>;
}

export function openCore(
  databaseUrl: string,
  options: ConnectionOptions = {},
  coreOptions: { readonly storage?: StorageConfig; readonly queryEmbedding?: EmbeddingPortFactory; readonly secretsKey?: SecretsKey } = {},
): OpenedCore {
  const connection = createConnection(databaseUrl, options);
  const queue = lazyJobQueue(databaseUrl);
  const changeFeed = createChangeFeed(connection.pool.options);
  return {
    core: createCore(connection.db, {
      jobQueue: queue.source,
      changeFeed,
      ...(coreOptions.storage === undefined ? {} : { storage: coreOptions.storage }),
      ...(coreOptions.queryEmbedding === undefined ? {} : { queryEmbedding: coreOptions.queryEmbedding }),
      ...(coreOptions.secretsKey === undefined ? {} : { secretsKey: coreOptions.secretsKey }),
    }),
    close: async () => {
      await changeFeed.close();
      await queue.close();
      await connection.close();
    },
  };
}

export interface OpenedBackupOps {
  readonly ops: BackupOps;
  close(): Promise<void>;
}

export function openBackupOps(databaseUrl: string, options: ConnectionOptions = {}): OpenedBackupOps {
  const connection = createConnection(databaseUrl, options);
  return { ops: createBackupOps(connection.db), close: connection.close };
}
