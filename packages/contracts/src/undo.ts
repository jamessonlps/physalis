import './zod-runtime.ts';
import { z } from 'zod';
import { AgentSessionId, CommentId, DocId, DocRef, FolderId, ListId, SpaceId, TaskId, TaskRef } from './ids.ts';
import { TaskLinkRelation } from './links.ts';
import { Recurrence } from './recurrence.ts';
import { ReminderTrigger } from './reminders.ts';

export const UNDO_EFFECTS = ['archive', 'restore', 'preserve', 'conflict', 'delete'] as const;
export const UndoEffect = z.enum(UNDO_EFFECTS);
export type UndoEffect = z.infer<typeof UndoEffect>;

export const UNDO_REASONS = [
  'created_by_session',
  'changed_by_session',
  'changed_after_session',
  'child_created_after',
  'child_kept',
  'dates_out_of_order',
  'comment_by_session',
  'container_not_empty',
  'occurrence_by_recurrence',
  'doc_text_kept',
  'link_added_by_session',
  'link_removed_by_session',
  'recurrence_by_session',
  'reminder_added_by_session',
  'reminder_removed_by_session',
  'reminder_past',
  'would_cycle',
  'opposite_link',
  'links_limit',
  'task_gone',
  'renamed_by_session',
  'attachment_added_by_session',
  'attachment_removed_by_session',
  'file_gone',
  'doc_gone',
  'archived_by_session',
  'deleted_by_session',
  'restored_by_session',
  'deleted_after_session',
  'place_gone',
  'policy_changed',
  'too_deep',
  'doc_text_by_session',
  'doc_text_changed_after',
] as const;
export const UndoReason = z.enum(UNDO_REASONS);
export type UndoReason = z.infer<typeof UndoReason>;

export const UndoLinkDetail = z.object({ kind: z.literal('link'), relation: TaskLinkRelation, otherRef: z.union([TaskRef, DocRef]).nullable() });
export const UndoReminderDetail = z.object({ kind: z.literal('reminder'), trigger: ReminderTrigger });
export const UndoRecurrenceDetail = z.object({ kind: z.literal('recurrence'), before: Recurrence.nullable() });
export const UndoRenameDetail = z.object({ kind: z.literal('rename'), from: z.string(), to: z.string() });
export const UndoAttachmentDetail = z.object({ kind: z.literal('attachment'), name: z.string() });
export const UndoDetail = z.discriminatedUnion('kind', [UndoLinkDetail, UndoReminderDetail, UndoRecurrenceDetail, UndoRenameDetail, UndoAttachmentDetail]);
export type UndoDetail = z.infer<typeof UndoDetail>;

export const UndoItem = z.object({
  itemId: TaskId,
  ref: TaskRef,
  title: z.string(),
  effect: UndoEffect.exclude(['delete']),
  reason: UndoReason,
  detail: UndoDetail.nullable(),
});
export type UndoItem = z.infer<typeof UndoItem>;

const Count = z.int().min(0);

export const UNDO_COMMENT_EXCERPT_MAX = 120;

export const UndoComment = z.object({
  commentId: CommentId,
  taskId: TaskId,
  taskRef: TaskRef,
  excerpt: z.string().max(UNDO_COMMENT_EXCERPT_MAX),
  effect: z.literal('delete'),
  reason: z.literal('comment_by_session'),
});
export type UndoComment = z.infer<typeof UndoComment>;

export const UndoDocTextDetail = z.object({
  kind: z.literal('doc_text'),
  hunks: z.int().min(1).describe('Number of passages (runs of top-level blocks)'),
});
export type UndoDocTextDetail = z.infer<typeof UndoDocTextDetail>;

export const UndoDoc = z.object({
  docId: DocId.nullable(),
  ref: DocRef,
  title: z.string(),
  effect: z.enum(['archive', 'preserve', 'restore', 'conflict', 'delete']),
  reason: z.enum([
    'created_by_session',
    'doc_text_kept',
    'attachment_added_by_session',
    'attachment_removed_by_session',
    'file_gone',
    'doc_gone',
    'archived_by_session',
    'deleted_by_session',
    'restored_by_session',
    'changed_after_session',
    'deleted_after_session',
    'doc_text_by_session',
    'doc_text_changed_after',
  ]),
  detail: z.discriminatedUnion('kind', [UndoAttachmentDetail, UndoDocTextDetail]).optional(),
});
export type UndoDoc = z.infer<typeof UndoDoc>;

export const UNDO_CONTAINER_KINDS = ['space', 'folder', 'list'] as const;
export const UndoContainerKind = z.enum(UNDO_CONTAINER_KINDS);
export type UndoContainerKind = z.infer<typeof UndoContainerKind>;

const containerOutcome = {
  name: z.string(),
  effect: z.enum(['archive', 'preserve']),
  reason: z.enum(['created_by_session', 'container_not_empty']),
} as const;
export const UndoContainer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('space'), id: SpaceId, ...containerOutcome }),
  z.object({ kind: z.literal('folder'), id: FolderId, ...containerOutcome }),
  z.object({ kind: z.literal('list'), id: ListId, ...containerOutcome }),
]);
export type UndoContainer = z.infer<typeof UndoContainer>;

export const UNDO_RENAME_KINDS = ['space', 'folder', 'list', 'doc'] as const;
export const UndoRenameKind = z.enum(UNDO_RENAME_KINDS);
export type UndoRenameKind = z.infer<typeof UndoRenameKind>;

export const UndoRename = z.object({
  kind: UndoRenameKind,
  id: z.uuid(),
  ref: DocRef.nullable(),
  effect: z.enum(['restore', 'preserve']),
  reason: z.enum(['renamed_by_session', 'changed_after_session']),
  detail: UndoRenameDetail,
});
export type UndoRename = z.infer<typeof UndoRename>;

export const UNDO_MOVE_KINDS = ['space', 'folder', 'list', 'doc'] as const;
export const UndoMoveKind = z.enum(UNDO_MOVE_KINDS);
export type UndoMoveKind = z.infer<typeof UndoMoveKind>;

export const UndoMoveDetail = z.object({ kind: z.literal('move'), from: z.array(z.string()).nullable(), to: z.array(z.string()).nullable() });
export type UndoMoveDetail = z.infer<typeof UndoMoveDetail>;

const undoMoveBase = {
  kind: UndoMoveKind,
  id: z.uuid(),
  ref: DocRef.nullable(),
  name: z.string(),
  detail: UndoMoveDetail,
} as const;

export const UndoMove = z.discriminatedUnion('effect', [
  z.object({ ...undoMoveBase, effect: z.literal('restore'), reason: z.literal('changed_by_session') }),
  z.object({ ...undoMoveBase, effect: z.literal('preserve'), reason: z.literal('changed_after_session') }),
  z.object({ ...undoMoveBase, effect: z.literal('conflict'), reason: z.enum(['would_cycle', 'too_deep', 'policy_changed', 'place_gone']) }),
]);
export type UndoMove = z.infer<typeof UndoMove>;

export const UndoAgentSessionPreview = z.object({
  sessionId: AgentSessionId,
  items: z.array(UndoItem),
  comments: z.array(UndoComment),
  docs: z.array(UndoDoc),
  containers: z.array(UndoContainer),
  renames: z.array(UndoRename),
  moves: z.array(UndoMove),
  alreadyUndone: Count,
});
export type UndoAgentSessionPreview = z.infer<typeof UndoAgentSessionPreview>;

export const UndoAgentSessionResponse = UndoAgentSessionPreview;
export type UndoAgentSessionResponse = UndoAgentSessionPreview;
