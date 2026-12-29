import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { ActivityId, DocRef, FolderId, ListId, SpaceId, TaskRef } from './ids.ts';
import { ActivityChange, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './reads.ts';
import { IsoDateTime } from './tasks.ts';

export const SESSION_WRITE_OPERATIONS = [
  'create_space',
  'create_folder',
  'create_list',
  'create_task',
  'update_task',
  'add_comment',
  'create_doc',
  'append_to_doc',
  'edit_doc',
  'create_tag',
  'add_tag',
  'remove_tag',
  'set_field_value',
  'create_checklist',
  'add_checklist_item',
  'update_checklist_item',
  'set_task_parent',
  'add_link',
  'remove_link',
  'set_recurrence',
  'add_reminder',
  'remove_reminder',
  'rename_space',
  'rename_folder',
  'rename_list',
  'rename_doc',
  'add_attachment',
  'remove_attachment',
  'archive_doc',
  'delete_doc',
  'restore_doc',
  'restore_doc_from_trash',
  'move_folder',
  'move_list',
  'move_doc',
  'reorder_space',
] as const;
export const SessionWriteOperation = z.enum(SESSION_WRITE_OPERATIONS);
export type SessionWriteOperation = z.infer<typeof SessionWriteOperation>;

export const SESSION_WRITE_TARGET_KINDS = ['space', 'folder', 'list', 'task', 'doc', 'tag'] as const;
export const SessionWriteTargetKind = z.enum(SESSION_WRITE_TARGET_KINDS);
export type SessionWriteTargetKind = z.infer<typeof SessionWriteTargetKind>;

export const SessionWriteTarget = z.object({
  kind: SessionWriteTargetKind,
  id: z.uuid(),
  ref: z.union([TaskRef, DocRef]).nullable(),
  name: z.string(),
  spaceId: SpaceId.nullable(),
  folderId: FolderId.nullable(),
  listId: ListId.nullable(),
});
export type SessionWriteTarget = z.infer<typeof SessionWriteTarget>;

export const MovePath = z.array(z.string()).nullable();
export type MovePath = z.infer<typeof MovePath>;

export const SessionWriteMove = z.object({ from: MovePath, to: MovePath });
export type SessionWriteMove = z.infer<typeof SessionWriteMove>;

export const SessionWrite = z.object({
  id: ActivityId,
  operation: SessionWriteOperation,
  createdAt: IsoDateTime,
  target: SessionWriteTarget,
  changes: z.array(ActivityChange),
  move: SessionWriteMove.nullable(),
});
export type SessionWrite = z.infer<typeof SessionWrite>;

export const ListSessionWritesInput = z.object({
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListSessionWritesInput = z.input<typeof ListSessionWritesInput>;
export type ParsedListSessionWritesInput = z.output<typeof ListSessionWritesInput>;

export const SessionWriteTotal = z.object({
  operation: SessionWriteOperation,
  count: z.int().min(1),
});
export type SessionWriteTotal = z.infer<typeof SessionWriteTotal>;

export const ListSessionWritesOutput = z.object({
  items: z.array(SessionWrite),
  nextCursor: z.string().nullable(),
  totals: z.array(SessionWriteTotal),
});
export type ListSessionWritesOutput = z.infer<typeof ListSessionWritesOutput>;
