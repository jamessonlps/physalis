import { DESCRIPTION_MAX_LENGTH, PAGE_LIMIT_DEFAULT, TaskId, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  ADD_COMMENT_OPERATION,
  commentsPage,
  DELETE_COMMENT_OPERATION,
  EDIT_COMMENT_OPERATION,
  normalizeAddCommentInput,
  normalizeDeleteCommentInput,
  normalizeEditCommentInput,
  normalizeListCommentsInput,
} from './comments.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { CommentCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const TASK = '019a0000-0000-7000-8000-000000002001';
const OTHER_TASK = '019a0000-0000-7000-8000-000000002002';
const COMMENT = '019a0000-0000-7000-8000-000000006001';

function issuesOf(run: () => unknown): ValidationIssue[] {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('[core:comment-input] comment request normalization', () => {
  it('[core:comment-input] the operation names are the contract\'s and the text comes out in NFC, with no other change', () => {
    expect([ADD_COMMENT_OPERATION, EDIT_COMMENT_OPERATION, DELETE_COMMENT_OPERATION]).toEqual(['add_comment', 'edit_comment', 'delete_comment']);
    const decomposed = 'Café **strong**  \n<script>x</script>';
    expect(normalizeAddCommentInput(TASK, { bodyMd: decomposed })).toEqual({ taskId: TASK, bodyMd: 'Café **strong**  \n<script>x</script>' });
    expect(normalizeEditCommentInput(TASK, COMMENT, { bodyMd: ' hi ' })).toEqual({ taskId: TASK, commentId: COMMENT, bodyMd: ' hi ' });
    expect(normalizeDeleteCommentInput(TASK, COMMENT)).toEqual({ taskId: TASK, commentId: COMMENT });
  });

  it('[core:comment-input] an invalid id is validation on its own path; empty text, only spaces, too large or with NUL is validation on bodyMd', () => {
    expect(issuesOf(() => normalizeAddCommentInput('x', { bodyMd: 'oi' }))).toEqual([{ path: ['task'], code: 'invalid_locator' }]);
    expect(issuesOf(() => normalizeEditCommentInput(TASK, 'y', { bodyMd: 'oi' }))).toEqual([{ path: ['commentId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeDeleteCommentInput(TASK, 'y'))).toEqual([{ path: ['commentId'], code: 'invalid_format' }]);
    const onlyBody = (issues: ValidationIssue[]) => issues.length > 0 && issues.every((issue) => issue.path.join('.') === 'bodyMd');
    expect(onlyBody(issuesOf(() => normalizeAddCommentInput(TASK, { bodyMd: '' })))).toBe(true);
    expect(onlyBody(issuesOf(() => normalizeAddCommentInput(TASK, { bodyMd: '  \n ' })))).toBe(true);
    expect(onlyBody(issuesOf(() => normalizeEditCommentInput(TASK, COMMENT, { bodyMd: 'a'.repeat(DESCRIPTION_MAX_LENGTH + 1) })))).toBe(true);
    expect(issuesOf(() => normalizeAddCommentInput(TASK, { bodyMd: 'a\u0000b' }))).toEqual([{ path: ['bodyMd'], code: 'invalid_character' }]);
  });

  it('[core:comment-input] an NFC form longer than the limit is refused even with the original within it', () => {
    const issues = issuesOf(() => normalizeAddCommentInput(TASK, { bodyMd: 'क़'.repeat(DESCRIPTION_MAX_LENGTH / 2 + 1) }));
    expect(issues).toEqual([{ path: ['bodyMd'], code: 'too_big' }]);
  });

  it('[core:comment-input] the page defaults to 50; a limit outside the range and a cursor that is not ours are validation', () => {
    const first = normalizeListCommentsInput(TASK, {});
    expect(first).toEqual({ taskId: TASK, limit: PAGE_LIMIT_DEFAULT, cursor: null });
    expect(commentsPage(TaskId.parse(TASK), first.cursor).after).toBeNull();
    expect(issuesOf(() => normalizeListCommentsInput(TASK, { limit: 0 }))).toMatchObject([{ path: ['limit'] }]);
    expect(issuesOf(() => normalizeListCommentsInput('x', {}))).toEqual([{ path: ['task'], code: 'invalid_locator' }]);
    expect(issuesOf(() => commentsPage(TaskId.parse(TASK), 'anything-at-all'))).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
  });

  it('[core:comment-input] the cursor returns the task\'s key and, in another task, gives cursor_query_mismatch', () => {
    const key = CommentCursorKey.parse({ c: '2026-11-06T12:00:00.123456Z', id: COMMENT });
    const cursor = encodeCursor(commentsPage(TaskId.parse(TASK), null).queryHash, key);

    expect(normalizeListCommentsInput(TASK, { cursor, limit: 10 })).toMatchObject({ limit: 10, cursor });
    expect(commentsPage(TaskId.parse(TASK), cursor)).toMatchObject({ after: key });
    expect(issuesOf(() => commentsPage(TaskId.parse(OTHER_TASK), cursor))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
  });
});
