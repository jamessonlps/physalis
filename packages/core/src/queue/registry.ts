import {
  CHUNK_EMBED_QUEUE,
  ChunkEmbedPayload,
  DOC_OPS_QUEUE,
  DocOpsPayload,
  FILE_CLEANUP_QUEUE,
  FileCleanupPayload,
  LINK_ITEM_QUEUE,
  LINK_QUEUE,
  LinkItemPayload,
  LinkPayload,
  NOTIFICATIONS_CLEANUP_QUEUE,
  NotificationsCleanupPayload,
  REINDEX_QUEUE,
  ReindexPayload,
  REMINDERS_DISPATCH_QUEUE,
  RemindersDispatchPayload,
  EXTRACT_QUEUE,
  ExtractPayload,
  IMPORT_RETRY_QUEUE,
  ImportRetryPayload,
  TRASH_PURGE_QUEUE,
  TrashPurgePayload,
  GITHUB_SYNC_QUEUE,
  GithubSyncPayload,
} from '@physalis/contracts';
import type { QueueDefinition } from './definition.ts';

export const REMINDERS_DISPATCH: QueueDefinition = {
  name: REMINDERS_DISPATCH_QUEUE,
  payload: RemindersDispatchPayload,
  options: { policy: 'exclusive' },
};

export const NOTIFICATIONS_CLEANUP: QueueDefinition = {
  name: NOTIFICATIONS_CLEANUP_QUEUE,
  payload: NotificationsCleanupPayload,
  options: { policy: 'exclusive' },
};

export const FILE_CLEANUP: QueueDefinition = {
  name: FILE_CLEANUP_QUEUE,
  payload: FileCleanupPayload,
  options: { policy: 'exclusive' },
};

export const DOC_OPS: QueueDefinition<DocOpsPayload> = {
  name: DOC_OPS_QUEUE,
  payload: DocOpsPayload,
};

export const CHUNK_EMBED: QueueDefinition<ChunkEmbedPayload> = {
  name: CHUNK_EMBED_QUEUE,
  payload: ChunkEmbedPayload,
  options: { policy: 'short' },
};

export const REINDEX: QueueDefinition = {
  name: REINDEX_QUEUE,
  payload: ReindexPayload,
  options: { policy: 'exclusive' },
};

export const LINK: QueueDefinition = {
  name: LINK_QUEUE,
  payload: LinkPayload,
  options: { policy: 'exclusive' },
};

export const EXTRACT: QueueDefinition = {
  name: EXTRACT_QUEUE,
  payload: ExtractPayload,
  options: { policy: 'exclusive' },
};

export const IMPORT_RETRY: QueueDefinition<ImportRetryPayload> = {
  name: IMPORT_RETRY_QUEUE,
  payload: ImportRetryPayload,
};

export const TRASH_PURGE: QueueDefinition = {
  name: TRASH_PURGE_QUEUE,
  payload: TrashPurgePayload,
  options: { policy: 'exclusive' },
};

export const LINK_ITEM: QueueDefinition<LinkItemPayload> = {
  name: LINK_ITEM_QUEUE,
  payload: LinkItemPayload,
  options: { policy: 'short' },
};

export const GITHUB_SYNC: QueueDefinition = {
  name: GITHUB_SYNC_QUEUE,
  payload: GithubSyncPayload,
  options: { policy: 'short' },
};

export const QUEUES: readonly QueueDefinition[] = [REMINDERS_DISPATCH, NOTIFICATIONS_CLEANUP, DOC_OPS, FILE_CLEANUP, CHUNK_EMBED, REINDEX, LINK, EXTRACT, IMPORT_RETRY, TRASH_PURGE, LINK_ITEM, GITHUB_SYNC];
