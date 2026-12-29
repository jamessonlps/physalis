import {
  CommentId,
  CreateCommentInput,
  DESCRIPTION_MAX_LENGTH,
  ListCommentsInput,
  TaskId,
  TaskIdOrRef,
  UpdateCommentInput,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { canonicalTaskLocator, decodeCursor, type TaskLocatorText } from '../../../shared/domain/index.ts';
import { CommentCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const ADD_COMMENT_OPERATION = 'add_comment';
export const EDIT_COMMENT_OPERATION = 'edit_comment';
export const DELETE_COMMENT_OPERATION = 'delete_comment';
export const LIST_COMMENTS_OPERATION = 'list_comments';

export type NormalizedAddComment = { readonly taskId: TaskLocatorText; readonly bodyMd: string };
export type NormalizedEditComment = { readonly taskId: TaskLocatorText; readonly commentId: CommentId; readonly bodyMd: string };
export type NormalizedDeleteComment = { readonly taskId: TaskLocatorText; readonly commentId: CommentId };
export type NormalizedAgentAddComment = { readonly taskId: TaskLocatorText; readonly bodyMd: string };

export interface NormalizedListComments {
  readonly taskId: TaskLocatorText;
  readonly limit: number;
  readonly cursor: string | null;
}

export interface CommentsPage {
  readonly after: CommentCursorKey | null;
  readonly queryHash: string;
}

function normalizeBody(bodyMd: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(bodyMd, ['bodyMd'], DESCRIPTION_MAX_LENGTH, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

function parseTask(taskId: unknown): TaskLocatorText {
  return canonicalTaskLocator(taskId);
}

function parseComment(commentId: unknown): CommentId {
  return parseOrFail(CommentId, commentId, ['commentId']);
}

export function normalizeAddCommentInput(taskId: unknown, value: unknown): NormalizedAddComment {
  const task = parseTask(taskId);
  return { taskId: task, bodyMd: normalizeBody(parseOrFail(CreateCommentInput, value).bodyMd) };
}

export function normalizeAgentAddCommentInput(taskId: unknown, value: unknown): NormalizedAgentAddComment {
  const task = canonicalTaskLocator(parseOrFail(TaskIdOrRef, taskId, ['taskId']));
  return { taskId: task, bodyMd: normalizeBody(parseOrFail(CreateCommentInput, value).bodyMd) };
}

export function normalizeEditCommentInput(taskId: unknown, commentId: unknown, value: unknown): NormalizedEditComment {
  const task = parseTask(taskId);
  const comment = parseComment(commentId);
  return { taskId: task, commentId: comment, bodyMd: normalizeBody(parseOrFail(UpdateCommentInput, value).bodyMd) };
}

export function normalizeDeleteCommentInput(taskId: unknown, commentId: unknown): NormalizedDeleteComment {
  return { taskId: parseTask(taskId), commentId: parseComment(commentId) };
}

export function normalizeListCommentsInput(taskId: unknown, value: unknown): NormalizedListComments {
  const task = parseTask(taskId);
  const parsed = parseOrFail(ListCommentsInput, value);
  return { taskId: task, limit: parsed.limit, cursor: parsed.cursor ?? null };
}

export function commentsPage(taskId: TaskId, cursor: string | null): CommentsPage {
  const queryHash = requestHash(LIST_COMMENTS_OPERATION, { taskId });
  return { after: cursor === null ? null : decodeCursor(cursor, queryHash, CommentCursorKey), queryHash };
}
