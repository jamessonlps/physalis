import { describe, expect, it } from 'vitest';
import { canonicalTaskLocator, DomainFailure, requestHash } from '../../../shared/domain/index.ts';
import {
  normalizeAddCommentInput,
  normalizeAgentAddCommentInput,
  normalizeDeleteCommentInput,
  normalizeEditCommentInput,
  normalizeListCommentsInput,
} from '../../task-content/domain/comments.ts';
import { normalizeFavoriteTarget } from '../../hierarchy/domain/favorites.ts';
import { normalizeSubtasksInput, normalizeTaskActivityInput } from './task-activity.ts';

const TASK_ID = '019a0000-0000-7000-8000-000000002001';
const UPPER_ID = TASK_ID.toUpperCase();
const COMMENT_ID = '019a0000-0000-7000-8000-000000006001';
const INVALID = { kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] };

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const NORMALIZERS: readonly [string, (task: unknown) => unknown][] = [
  ['add_comment', (task) => normalizeAddCommentInput(task, { bodyMd: 'oi' }).taskId],
  ['edit_comment', (task) => normalizeEditCommentInput(task, COMMENT_ID, { bodyMd: 'oi' }).taskId],
  ['delete_comment', (task) => normalizeDeleteCommentInput(task, COMMENT_ID).taskId],
  ['list_comments', (task) => normalizeListCommentsInput(task, {}).taskId],
  ['list_task_activity', (task) => normalizeTaskActivityInput(task, {}).taskId],
  ['list_subtasks', (task) => normalizeSubtasksInput(task)],
  ['set_favorite', (task) => normalizeFavoriteTarget({ kind: 'task', id: task }).id],
];

describe('[core:task-locator-normalize] the task of a request is its id or its ref', () => {
  it('[core:task-locator-normalize] every normalizer keeps the id as it came (its case too) and canonizes the ref', () => {
    for (const [name, normalize] of NORMALIZERS) {
      expect(normalize(TASK_ID), name).toBe(TASK_ID);
      expect(normalize(UPPER_ID), name).toBe(UPPER_ID);
      expect(normalize('task-12'), name).toBe('TASK-12');
      expect(normalize(' TASK-12 '), name).toBe('TASK-12');
    }
  });

  it('[core:task-locator-normalize] text that is neither an id nor a ref, or a value that is not text, is invalid_locator on task', () => {
    for (const [name, normalize] of NORMALIZERS) {
      for (const value of ['x', '', 'TASK-', 'DOC-1', '12', undefined, 12, null]) expect(failureOf(() => normalize(value)), `${name} ${String(value)}`).toEqual(INVALID);
    }
    expect(failureOf(() => canonicalTaskLocator({ id: TASK_ID }))).toEqual(INVALID);
  });

  it('[core:task-locator-normalize] by id, the hashed object is byte for byte the old format of each of the five writes', () => {
    const body = 'Text of the comment';
    expect(requestHash('add_comment', normalizeAddCommentInput(TASK_ID, { bodyMd: body }))).toBe(requestHash('add_comment', { taskId: TASK_ID, bodyMd: body }));
    expect(requestHash('edit_comment', normalizeEditCommentInput(TASK_ID, COMMENT_ID, { bodyMd: body }))).toBe(
      requestHash('edit_comment', { taskId: TASK_ID, commentId: COMMENT_ID, bodyMd: body }),
    );
    expect(requestHash('delete_comment', normalizeDeleteCommentInput(TASK_ID, COMMENT_ID))).toBe(requestHash('delete_comment', { taskId: TASK_ID, commentId: COMMENT_ID }));
    expect(requestHash('set_favorite', normalizeFavoriteTarget({ kind: 'task', id: TASK_ID }))).toBe(requestHash('set_favorite', { kind: 'task', id: TASK_ID }));
    expect(requestHash('unset_favorite', normalizeFavoriteTarget({ kind: 'task', id: TASK_ID }))).toBe(requestHash('unset_favorite', { kind: 'task', id: TASK_ID }));
  });

  it('[core:task-locator-normalize] by ref, the hash is that of the canonical ref, whatever its case, and differs from the hash by id', () => {
    const lower = normalizeAddCommentInput('task-12', { bodyMd: 'oi' });
    const upper = normalizeAddCommentInput('TASK-12', { bodyMd: 'oi' });
    expect(lower).toEqual({ taskId: 'TASK-12', bodyMd: 'oi' });
    expect(requestHash('add_comment', lower)).toBe(requestHash('add_comment', upper));
    expect(requestHash('add_comment', lower)).not.toBe(requestHash('add_comment', normalizeAddCommentInput(TASK_ID, { bodyMd: 'oi' })));
    expect(normalizeFavoriteTarget({ kind: 'task', id: 'task-12', extra: true })).toEqual({ kind: 'task', id: 'TASK-12' });
  });

  it('[core:task-locator-normalize] the agent comment takes the id or the ref as it came (the hash is of what was sent), and refuses the rest on taskId', () => {
    expect(normalizeAgentAddCommentInput(TASK_ID, { bodyMd: 'oi' })).toEqual({ taskId: TASK_ID, bodyMd: 'oi' });
    expect(normalizeAgentAddCommentInput(UPPER_ID, { bodyMd: 'oi' }).taskId).toBe(UPPER_ID);
    expect(normalizeAgentAddCommentInput('TASK-12', { bodyMd: 'oi' })).toEqual({ taskId: 'TASK-12', bodyMd: 'oi' });
    expect(requestHash('add_comment', normalizeAgentAddCommentInput('TASK-12', { bodyMd: 'oi' }))).not.toBe(requestHash('add_comment', normalizeAgentAddCommentInput(TASK_ID, { bodyMd: 'oi' })));
    for (const value of ['TASK-0', 'TASK-01', 'DOC-1', 'x', undefined]) {
      expect(failureOf(() => normalizeAgentAddCommentInput(value, { bodyMd: 'oi' })), String(value)).toEqual({
        kind: 'validation',
        issues: [{ path: ['taskId'], code: value === undefined ? 'invalid_type' : 'invalid_format' }],
      });
    }
  });
});
