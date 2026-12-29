import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { DocLocation } from './doc-location.ts';
import { ActorId, DocId, DocRef, ListId, TaskId, TaskRef } from './ids.ts';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, TaskSummary } from './reads.ts';
import { IsoDateTime, REVISION_MAX } from './tasks.ts';

export const TRASH_RETENTION_DAYS = 30;

export const TRASH_ERROR_CODES = {
  notInTrash: 'not_in_trash',
  listGone: 'list_gone',
  parentInTrash: 'parent_in_trash',
  sourceInTrash: 'source_in_trash',
  locationArchived: 'location_archived',
} as const;

export const DeleteTaskInput = z.object({ expectedRevision: z.int().min(1).max(REVISION_MAX) });
export type DeleteTaskInput = z.input<typeof DeleteTaskInput>;
export type ParsedDeleteTaskInput = z.output<typeof DeleteTaskInput>;

export const TrashedTaskRef = z.object({
  id: TaskId,
  ref: TaskRef,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(2),
});
export type TrashedTaskRef = z.infer<typeof TrashedTaskRef>;

export const DeleteTaskResponse = z.object({ deletedAt: IsoDateTime, deleted: z.array(TrashedTaskRef).min(1) });
export type DeleteTaskResponse = z.infer<typeof DeleteTaskResponse>;

export const RestoreFromTrashResponse = z.object({ restored: z.array(TrashedTaskRef).min(1) });
export type RestoreFromTrashResponse = z.infer<typeof RestoreFromTrashResponse>;

export const PurgedTask = z.object({ id: TaskId, ref: TaskRef });
export type PurgedTask = z.infer<typeof PurgedTask>;

export const PurgeTrashedTaskResponse = z.object({ purged: z.array(PurgedTask).min(1) });
export type PurgeTrashedTaskResponse = z.infer<typeof PurgeTrashedTaskResponse>;

export const ListTrashInput = z.object({
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListTrashInput = z.input<typeof ListTrashInput>;
export type ParsedListTrashInput = z.output<typeof ListTrashInput>;

export const TrashOrigin = z.object({
  listId: ListId,
  listName: z.string(),
  folderName: z.string().nullable(),
  spaceName: z.string(),
  available: z.boolean(),
});
export type TrashOrigin = z.infer<typeof TrashOrigin>;

export const TrashedTask = z.object({
  kind: z.literal('task'),
  task: TaskSummary,
  deletedAt: IsoDateTime,
  deletedByActorId: ActorId,
  purgeAt: IsoDateTime,
  daysLeft: z.int().min(0).max(TRASH_RETENTION_DAYS),
  origin: TrashOrigin,
  subtaskCount: z.int().min(0),
});
export type TrashedTask = z.infer<typeof TrashedTask>;

export const TrashDocOrigin = z.object({
  location: DocLocation,
  spaceName: z.string(),
  folderName: z.string().nullable(),
  listName: z.string().nullable(),
  available: z.boolean(),
});
export type TrashDocOrigin = z.infer<typeof TrashDocOrigin>;

export const TrashedDocSummary = z.object({ id: DocId, ref: DocRef, title: z.string() });
export type TrashedDocSummary = z.infer<typeof TrashedDocSummary>;

export const TrashedDoc = z.object({
  kind: z.literal('doc'),
  doc: TrashedDocSummary,
  deletedAt: IsoDateTime,
  deletedByActorId: ActorId,
  purgeAt: IsoDateTime,
  daysLeft: z.int().min(0).max(TRASH_RETENTION_DAYS),
  origin: TrashDocOrigin,
  archived: z.boolean(),
});
export type TrashedDoc = z.infer<typeof TrashedDoc>;

export const TrashItem = z.discriminatedUnion('kind', [TrashedTask, TrashedDoc]);
export type TrashItem = z.infer<typeof TrashItem>;

export const ListTrashOutput = z.object({
  items: z.array(TrashItem),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
});
export type ListTrashOutput = z.infer<typeof ListTrashOutput>;

const DocStateChange = { id: DocId, ref: DocRef, revision: z.int().min(2) };

export const DeleteDocResponse = z.object({ ...DocStateChange, deletedAt: IsoDateTime });
export type DeleteDocResponse = z.infer<typeof DeleteDocResponse>;

export const RestoreDocFromTrashResponse = z.object(DocStateChange);
export type RestoreDocFromTrashResponse = z.infer<typeof RestoreDocFromTrashResponse>;

export const PurgeTrashedDocResponse = z.object({ id: DocId, ref: DocRef });
export type PurgeTrashedDocResponse = z.infer<typeof PurgeTrashedDocResponse>;
