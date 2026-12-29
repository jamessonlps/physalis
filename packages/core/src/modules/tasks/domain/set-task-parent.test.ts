import { ListId, TaskId, type DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import {
  assertParentChange,
  normalizeSetTaskParentInput,
  parentRefusal,
  SET_TASK_PARENT_OPERATION,
  type ParentChange,
  type ParentRow,
} from './set-task-parent.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const TASK = TaskId.parse(uuid(1));
const MOTHER = TaskId.parse(uuid(2));
const LIST = ListId.parse(uuid(900));
const OTHER_LIST = ListId.parse(uuid(901));

const PARENT: ParentRow = { listId: LIST, parentTaskId: null, archived: false };

function change(overrides: Partial<ParentChange> = {}): ParentChange {
  return {
    request: { taskId: TASK, expectedRevision: 3, parentTaskId: MOTHER },
    task: { listId: LIST, parentTaskId: null, revision: 3 },
    parent: PARENT,
    hasSubtasks: false,
    ...overrides,
  };
}

function errorOf(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const refused = (code: string): DomainError => ({ kind: 'validation', issues: [{ path: ['parentTaskId'], code }] });

describe('[core:reparent-validations] rules of reparenting', () => {
  it('[core:reparent-validations] normalizes the request; a task as its own parent is parent_is_self; the hash depends on the parent', () => {
    const promote = normalizeSetTaskParentInput({ taskId: TASK, expectedRevision: 3, parentTaskId: null });
    const nest = normalizeSetTaskParentInput({ taskId: TASK, expectedRevision: 3, parentTaskId: MOTHER, extra: 'ignored' });

    expect(promote).toEqual({ taskId: TASK, expectedRevision: 3, parentTaskId: null });
    expect(nest).toEqual({ taskId: TASK, expectedRevision: 3, parentTaskId: MOTHER });
    expect(requestHash(SET_TASK_PARENT_OPERATION, promote)).not.toBe(requestHash(SET_TASK_PARENT_OPERATION, nest));
    expect(errorOf(() => normalizeSetTaskParentInput({ taskId: TASK, expectedRevision: 3, parentTaskId: TASK }))).toEqual(refused('parent_is_self'));
    expect(errorOf(() => normalizeSetTaskParentInput({ taskId: TASK, expectedRevision: 0 }))).toMatchObject({ kind: 'validation' });
  });

  it('[core:reparent-validations] becoming a subtask of a top-level task of the same list passes; promoting a subtask passes too', () => {
    expect(() => {
      assertParentChange(change());
    }).not.toThrow();
    expect(() => {
      assertParentChange(change({ request: { taskId: TASK, expectedRevision: 3, parentTaskId: null }, task: { listId: LIST, parentTaskId: MOTHER, revision: 3 }, parent: undefined }));
    }).not.toThrow();
  });

  it('[core:reparent-validations] a mismatched revision is conflict revision, before any other rule', () => {
    expect(errorOf(() => { assertParentChange(change({ task: { listId: LIST, parentTaskId: null, revision: 4 }, parent: undefined })); })).toEqual({
      kind: 'conflict',
      reason: 'revision',
    });
  });

  it('[core:reparent-validations] promoting one that is already top-level is already_root', () => {
    expect(errorOf(() => { assertParentChange(change({ request: { taskId: TASK, expectedRevision: 3, parentTaskId: null }, parent: undefined })); })).toEqual(
      refused('already_root'),
    );
  });

  it('[core:reparent-validations] a parent that does not exist is not_found task; one from another list, archived, or a subtask is refused on the field', () => {
    expect(errorOf(() => { assertParentChange(change({ parent: undefined })); })).toEqual({ kind: 'not_found', resource: 'task' });
    expect(errorOf(() => { assertParentChange(change({ parent: { ...PARENT, listId: OTHER_LIST } })); })).toEqual(refused('parent_outside_list'));
    expect(errorOf(() => { assertParentChange(change({ parent: { ...PARENT, archived: true } })); })).toEqual(refused('parent_archived'));
    expect(errorOf(() => { assertParentChange(change({ parent: { ...PARENT, parentTaskId: TaskId.parse(uuid(3)) } })); })).toEqual(refused('parent_is_subtask'));
  });

  it('[core:reparent-validations] a task with subtasks (archived included) does not become a subtask: task_has_subtasks', () => {
    expect(errorOf(() => { assertParentChange(change({ hasSubtasks: true })); })).toEqual(refused('task_has_subtasks'));
  });

  it('[core:reparent-validations] parentRefusal: the parent rule that create_task also uses, in the order list, archived, subtask', () => {
    expect(parentRefusal(PARENT, LIST)).toBeNull();
    expect(parentRefusal({ listId: OTHER_LIST, parentTaskId: MOTHER, archived: true }, LIST)).toEqual({ path: ['parentTaskId'], code: 'parent_outside_list' });
    expect(parentRefusal({ ...PARENT, parentTaskId: MOTHER, archived: true }, LIST)).toEqual({ path: ['parentTaskId'], code: 'parent_archived' });
    expect(parentRefusal({ ...PARENT, parentTaskId: MOTHER }, LIST)).toEqual({ path: ['parentTaskId'], code: 'parent_is_subtask' });
  });
});
