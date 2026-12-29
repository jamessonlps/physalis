import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { ActivityActor, ActivitySession, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './reads.ts';
import { CommentId, TaskId } from './ids.ts';
import { DESCRIPTION_MAX_LENGTH, IsoDateTime } from './tasks.ts';

export const COMMENT_OPERATIONS = ['add_comment', 'edit_comment', 'delete_comment'] as const;
export const CommentOperation = z.enum(COMMENT_OPERATIONS);
export type CommentOperation = z.infer<typeof CommentOperation>;

export const CommentBody = z
  .string()
  .min(1)
  .max(DESCRIPTION_MAX_LENGTH)
  .refine((value) => /\S/.test(value), { error: 'Comment cannot be only whitespace.' });

export const Comment = z.object({
  id: CommentId,
  taskId: TaskId,
  author: ActivityActor,
  session: ActivitySession.nullable(),
  bodyMd: z.string(),
  createdAt: IsoDateTime,
  editedAt: IsoDateTime.nullable(),
});
export type Comment = z.infer<typeof Comment>;

export const CreateCommentInput = z.object({ bodyMd: CommentBody });
export type CreateCommentInput = z.input<typeof CreateCommentInput>;

export const UpdateCommentInput = z.object({ bodyMd: CommentBody });
export type UpdateCommentInput = z.input<typeof UpdateCommentInput>;

export const ListCommentsInput = z.object({
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListCommentsInput = z.input<typeof ListCommentsInput>;
export type ParsedListCommentsInput = z.output<typeof ListCommentsInput>;

export const ListCommentsOutput = z.object({ items: z.array(Comment), nextCursor: z.string().nullable() });
export type ListCommentsOutput = z.infer<typeof ListCommentsOutput>;

export const CreateCommentResponse = Comment;
export type CreateCommentResponse = Comment;
export const UpdateCommentResponse = Comment;
export type UpdateCommentResponse = Comment;

export const DeleteCommentResponse = z.object({ id: CommentId });
export type DeleteCommentResponse = z.infer<typeof DeleteCommentResponse>;
