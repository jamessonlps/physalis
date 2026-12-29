import './zod-runtime.ts';
import { z } from 'zod';
import { TraceId } from './context.ts';
import { ActorId, DocId, DocOperationId, WorkspaceId } from './ids.ts';

export const JOB_PAYLOAD_VERSION = 1;

export const SpanId = z.string().regex(/^[0-9a-f]{16}$/);

export const JobPayloadBase = z.object({
  version: z.literal(JOB_PAYLOAD_VERSION),
  workspaceId: WorkspaceId,
  traceId: TraceId.optional(),
  spanId: SpanId.optional(),
});
export type JobPayloadBase = z.infer<typeof JobPayloadBase>;

export const ItemJobPayload = JobPayloadBase.extend({
  itemId: z.uuid(),
  revision: z.int().min(1),
});
export type ItemJobPayload = z.infer<typeof ItemJobPayload>;

export const REMINDERS_DISPATCH_QUEUE = 'reminders.dispatch';
export const RemindersDispatchPayload = JobPayloadBase;
export type RemindersDispatchPayload = z.infer<typeof RemindersDispatchPayload>;

export const NOTIFICATIONS_CLEANUP_QUEUE = 'notifications.cleanup';
export const NotificationsCleanupPayload = JobPayloadBase;
export type NotificationsCleanupPayload = z.infer<typeof NotificationsCleanupPayload>;

export const DOC_OPS_QUEUE = 'doc-ops';
export const DocOpsPayload = JobPayloadBase.extend({
  docItemId: DocId,
  operationId: DocOperationId.nullable(),
});
export type DocOpsPayload = z.infer<typeof DocOpsPayload>;

export const FILE_CLEANUP_QUEUE = 'file-cleanup';
export const FileCleanupPayload = JobPayloadBase;
export type FileCleanupPayload = z.infer<typeof FileCleanupPayload>;

export const CHUNK_EMBED_QUEUE = 'chunk-embed';
export const ChunkEmbedPayload = JobPayloadBase.extend({ itemId: z.uuid() }).strict();
export type ChunkEmbedPayload = z.infer<typeof ChunkEmbedPayload>;

export const REINDEX_QUEUE = 'reindex';
export const ReindexPayload = JobPayloadBase.strict();
export type ReindexPayload = z.infer<typeof ReindexPayload>;

export const LINK_QUEUE = 'link';
export const LinkPayload = JobPayloadBase.strict();
export type LinkPayload = z.infer<typeof LinkPayload>;

export const LINK_ITEM_QUEUE = 'link-item';
export const LinkItemPayload = JobPayloadBase.extend({ itemId: z.uuid() }).strict();
export type LinkItemPayload = z.infer<typeof LinkItemPayload>;

export const LINK_SWEEP_BATCH_SIZE = 50;
export const LINK_SWEEP_MAX_ITEMS = 500;
export const LINK_TARGETS_MAX = 200;

export const CHUNK_TEXT_MAX = 60000;
export const CHUNKS_PER_ITEM_MAX = 1000;

export const EXTRACT_QUEUE = 'extract';
export const ExtractPayload = JobPayloadBase.strict();
export type ExtractPayload = z.infer<typeof ExtractPayload>;

export const IMPORT_RETRY_QUEUE = 'import-retry';
export const ImportRetryPayload = JobPayloadBase.extend({
  importId: z.uuid(),
  actorId: ActorId,
  noteIds: z.array(z.uuid()).min(1).max(100),
}).strict();
export type ImportRetryPayload = z.infer<typeof ImportRetryPayload>;

export const TRASH_PURGE_QUEUE = 'trash-purge';
export const TrashPurgePayload = JobPayloadBase.strict();
export type TrashPurgePayload = z.infer<typeof TrashPurgePayload>;

export const GITHUB_SYNC_QUEUE = 'github-sync';
export const GithubSyncPayload = JobPayloadBase.strict();
export type GithubSyncPayload = z.infer<typeof GithubSyncPayload>;
