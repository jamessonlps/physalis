import { JOB_PAYLOAD_VERSION, type JobPayloadBase, type WorkspaceId } from '@physalis/contracts';
import { createConnection, type ConnectionOptions } from '@physalis/db';
import type { StorageConfig } from '../modules/files/index.ts';
import { releaseAiCall, reserveAiCall, settleAiCall } from '../modules/ai/index.ts';
import type { EmbeddingBudget, EmbeddingPortFactory } from '../modules/brain/index.ts';
import { extractWorkspace, workspacesWithExtractableFiles } from '../modules/brain/index.ts';
import { indexItem, isIndexingStale } from '../modules/brain/index.ts';
import { retryImportNotes } from '../modules/agents/index.ts';
import { extractLinks, linkWorkspace } from '../modules/brain/index.ts';
import { reindexWorkspace, workspacesToReindex } from '../modules/brain/index.ts';
import {
  cleanupNotifications,
  dispatchDueReminders,
  ReminderDispatchError,
  workspacesWithDueReminders,
  workspacesWithExpiredNotifications,
} from '../modules/reminders/index.ts';
import { cleanupFiles, FILE_PENDING_TTL_DEFAULT_MINUTES, FileCleanupError, workspacesWithCleanableFiles } from '../modules/files/index.ts';
import { purgeExpiredTrash, workspacesWithExpiredTrash } from '../modules/tasks/index.ts';
import { pruneDocVersions, purgeExpiredTrashDocs, workspacesWithPrunableDocVersions } from '../modules/docs/index.ts';
import { createObjectStorage } from '../modules/files/index.ts';
import { createGithubClient, syncGithubWorkspace, workspacesToSyncGithub, type GithubConfig } from '../modules/github/index.ts';
import type { SecretsKey } from '../shared/domain/index.ts';
import { createJobHandler } from '../queue/index.ts';
import type { JobHandler } from '../queue/index.ts';
import { CHUNK_EMBED, EXTRACT, FILE_CLEANUP, GITHUB_SYNC, IMPORT_RETRY, LINK, LINK_ITEM, NOTIFICATIONS_CLEANUP, REINDEX, REMINDERS_DISPATCH, TRASH_PURGE } from '../queue/index.ts';
import type { QueueTick } from '../queue/index.ts';

export const REMINDERS_DISPATCH_EVERY_SECONDS = 60;
export const NOTIFICATIONS_CLEANUP_EVERY_SECONDS = 3600;
export const FILE_CLEANUP_EVERY_SECONDS = 600;
export const REINDEX_EVERY_SECONDS = 60;
export const LINK_EVERY_SECONDS = 60;
export const EXTRACT_EVERY_SECONDS = 60;
export const TRASH_PURGE_EVERY_SECONDS = 86400;
export const GITHUB_SYNC_EVERY_SECONDS = 60;
const POOL_SIZE = 12;

export interface JobBindings {
  readonly handlers: readonly JobHandler[];
  readonly ticks: readonly QueueTick[];
  readonly close: () => Promise<void>;
}

export interface JobBindingsOptions {
  readonly now?: () => Date;
  readonly connection?: ConnectionOptions;
  readonly storage?: StorageConfig;
  readonly pendingTtlMinutes?: number;
  readonly embedding?: EmbeddingPortFactory;
  readonly github?: GithubConfig;
  readonly secretsKey?: SecretsKey;
}

function payloadsOf(workspaces: readonly WorkspaceId[]): JobPayloadBase[] {
  return workspaces.map((workspaceId) => ({ version: JOB_PAYLOAD_VERSION, workspaceId }));
}

export function openJobBindings(databaseUrl: string, options: JobBindingsOptions = {}): JobBindings {
  const now = options.now ?? (() => new Date());
  const connection = createConnection(databaseUrl, { max: POOL_SIZE, ...options.connection });
  const { db } = connection;
  const storage = options.storage === undefined ? undefined : createObjectStorage(options.storage);
  const ttlMinutes = options.pendingTtlMinutes ?? FILE_PENDING_TTL_DEFAULT_MINUTES;
  const budget: EmbeddingBudget = {
    reserveAiCall: (context, input, at) => reserveAiCall(db, context, input, at),
    settleAiCall: (context, usageId, input, at) => settleAiCall(db, context, usageId, input, at),
    releaseAiCall: (context, usageId, input, at) => releaseAiCall(db, context, usageId, input, at),
  };
  const embedding = options.embedding?.(budget);
  const github = options.github === undefined ? undefined : createGithubClient(options.github);
  const handlers = [
    createJobHandler(REMINDERS_DISPATCH, {
      handle: async (payload, ctx) => {
        const result = await dispatchDueReminders(db, payload.workspaceId, now(), { lastAttempt: ctx.lastAttempt });
        if (result.failed === 0) return;
        ctx.log.warn({ job_queue: ctx.queue, job_id: ctx.jobId, job_attempt: ctx.attempt, failed_count: result.failed }, 'reminders did not go out');
        throw new ReminderDispatchError();
      },
    }),
    createJobHandler(NOTIFICATIONS_CLEANUP, {
      handle: async (payload) => {
        await cleanupNotifications(db, payload.workspaceId, now());
      },
    }),
    createJobHandler(FILE_CLEANUP, {
      handle: async (payload, ctx) => {
        if (storage === undefined) return;
        const result = await cleanupFiles(db, storage, payload.workspaceId, now(), ttlMinutes);
        if (result.failed === 0) return;
        ctx.log.warn({ job_queue: ctx.queue, job_id: ctx.jobId, job_attempt: ctx.attempt, failed_count: result.failed }, 'files did not go out');
        throw new FileCleanupError();
      },
    }),
    createJobHandler(CHUNK_EMBED, {
      isStale: (payload) => isIndexingStale(db, payload.workspaceId, payload.itemId),
      handle: async (payload) => {
        await indexItem(db, payload.workspaceId, payload.itemId, { embedding });
      },
    }),
    createJobHandler(REINDEX, {
      handle: async (payload, ctx) => {
        await reindexWorkspace(db, payload.workspaceId, { embedding, log: ctx.log });
      },
    }),
    createJobHandler(LINK, {
      handle: async (payload, ctx) => {
        await linkWorkspace(db, payload.workspaceId, { log: ctx.log });
      },
    }),
    createJobHandler(EXTRACT, {
      handle: async (payload, ctx) => {
        if (storage === undefined) return;
        await extractWorkspace(db, storage, payload.workspaceId, { embedding, log: ctx.log, signal: ctx.signal });
      },
    }),
    createJobHandler(IMPORT_RETRY, {
      handle: async (payload) => {
        await retryImportNotes(db, payload, now());
      },
    }),
    createJobHandler(LINK_ITEM, {
      handle: async (payload) => {
        await extractLinks(db, payload.workspaceId, payload.itemId);
      },
    }),
    createJobHandler(GITHUB_SYNC, {
      handle: async (payload, ctx) => {
        if (github === undefined) return;
        await syncGithubWorkspace(db, payload.workspaceId, { client: github, secretsKey: options.secretsKey, now: now(), log: ctx.log });
      },
    }),
    createJobHandler(TRASH_PURGE, {
      handle: async (payload) => {
        const at = now();
        await purgeExpiredTrash(db, payload.workspaceId, at);
        await purgeExpiredTrashDocs(db, payload.workspaceId, at);
        await pruneDocVersions(db, payload.workspaceId);
      },
    }),
  ];
  const ticks: QueueTick[] = [
    {
      queue: REMINDERS_DISPATCH.name,
      everySeconds: REMINDERS_DISPATCH_EVERY_SECONDS,
      payloads: async (at) => payloadsOf(await workspacesWithDueReminders(db, at)),
    },
    {
      queue: NOTIFICATIONS_CLEANUP.name,
      everySeconds: NOTIFICATIONS_CLEANUP_EVERY_SECONDS,
      payloads: async (at) => payloadsOf(await workspacesWithExpiredNotifications(db, at)),
    },
    {
      queue: FILE_CLEANUP.name,
      everySeconds: FILE_CLEANUP_EVERY_SECONDS,
      payloads: async (at) => (storage === undefined ? [] : payloadsOf(await workspacesWithCleanableFiles(db, at, ttlMinutes))),
    },
    {
      queue: REINDEX.name,
      everySeconds: REINDEX_EVERY_SECONDS,
      payloads: async () => payloadsOf(await workspacesToReindex(db)),
    },
    {
      queue: LINK.name,
      everySeconds: LINK_EVERY_SECONDS,
      payloads: async () => payloadsOf(await workspacesToReindex(db)),
    },
    {
      queue: EXTRACT.name,
      everySeconds: EXTRACT_EVERY_SECONDS,
      payloads: async () => (storage === undefined ? [] : payloadsOf(await workspacesWithExtractableFiles(db))),
    },
    {
      queue: TRASH_PURGE.name,
      everySeconds: TRASH_PURGE_EVERY_SECONDS,
      payloads: async (at) => {
        const workspaces = new Set([...(await workspacesWithExpiredTrash(db, at)), ...(await workspacesWithPrunableDocVersions(db))]);
        return payloadsOf([...workspaces].sort());
      },
    },
    {
      queue: GITHUB_SYNC.name,
      everySeconds: GITHUB_SYNC_EVERY_SECONDS,
      payloads: async (at) => (github === undefined ? [] : payloadsOf(await workspacesToSyncGithub(db, at))),
    },
  ];
  return { handlers, ticks, close: connection.close };
}
