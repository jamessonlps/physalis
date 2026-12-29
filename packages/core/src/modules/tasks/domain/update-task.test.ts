import {
  CONTRACT_VERSION,
  DESCRIPTION_MAX_LENGTH,
  ESTIMATE_MAX_MINUTES,
  StatusId,
  TITLE_MAX_LENGTH,
  type ValidationIssue,
} from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { CREATE_TASK_OPERATION } from './create-task.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import {
  diffTaskChanges,
  mergedDateIssues,
  normalizeUpdateTaskInput,
  UPDATE_TASK_OPERATION,
  type TaskFieldValues,
} from './update-task.ts';

const TASK = '019a0000-0000-7000-8000-000000002000';
const STATUS = '019a0000-0000-7000-8000-000000001101';
const OTHER_STATUS = '019a0000-0000-7000-8000-000000001102';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

const DECOMPOSED = 'Café';
const GROWS_IN_NFC = 'क़';

function update(changes: unknown, expectedRevision: unknown = 3) {
  return normalizeUpdateTaskInput({ taskId: TASK, expectedRevision, changes });
}

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

const CURRENT: TaskFieldValues = {
  title: 'Review contract',
  descriptionMd: 'Current Text',
  statusId: StatusId.parse(STATUS),
  priority: 'normal',
  taskType: 'task',
  startDate: '2026-11-10',
  dueDate: '2026-11-20',
  assigneeActorId: null,
  estimateMinutes: 30,
};

function current(overrides: Partial<TaskFieldValues> = {}): TaskFieldValues {
  return { ...CURRENT, ...overrides };
}

describe('[core:changes-normalization] normalization of update_task', () => {
  it('[core:changes-normalization] keeps only the fields present, with the title trimmed and the title and description in NFC', () => {
    const normalized = update({ title: `  ${DECOMPOSED} \n`, descriptionMd: `## ${DECOMPOSED}`, priority: 'urgent' });

    expect(normalized).toEqual({
      taskId: TASK,
      expectedRevision: 3,
      changes: { title: 'Café', descriptionMd: '## Café', priority: 'urgent' },
    });
    expect(Object.keys(normalized.changes)).toEqual(['title', 'descriptionMd', 'priority']);
  });

  it('[core:changes-normalization] accepts the nine fields of the list with the values given', () => {
    const changes = {
      title: 'Plan ahead',
      descriptionMd: 'Details',
      statusId: STATUS,
      priority: 'high',
      taskType: 'bug',
      startDate: '2026-11-01',
      dueDate: '2026-11-30',
      assigneeActorId: ACTOR,
      estimateMinutes: ESTIMATE_MAX_MINUTES,
    };

    expect(update(changes).changes).toEqual(changes);
  });

  it('[core:changes-normalization] null clears priority, dates, assignee and estimate, and a null description becomes empty', () => {
    const normalized = update({
      descriptionMd: null,
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
    });

    expect(normalized.changes).toEqual({
      descriptionMd: '',
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
    });
  });

  it('[core:changes-normalization] a field present with undefined counts as absent', () => {
    expect(update({ title: undefined, priority: 'normal' }).changes).toEqual({ priority: 'normal' });
    expect(Object.keys(update({ title: undefined, priority: 'normal' }).changes)).toEqual(['priority']);
  });

  it('[core:changes-normalization] title, status and type do not accept null', () => {
    expect(issuesOf(() => update({ title: null, statusId: null, taskType: null }))).toEqual([
      { path: ['changes', 'title'], code: 'invalid_type' },
      { path: ['changes', 'statusId'], code: 'invalid_type' },
      { path: ['changes', 'taskType'], code: 'invalid_value' },
    ]);
  });

  it('[core:changes-normalization] a field outside the explicit list is unrecognized_keys, even alongside valid fields', () => {
    for (const field of ['listId', 'parentTaskId', 'archivedAt', 'position', 'revision', 'ref', 'authorActorId']) {
      expect(issuesOf(() => update({ title: 'Plan ahead', [field]: 'x' }))).toEqual([{ path: ['changes'], code: 'unrecognized_keys' }]);
    }
  });

  it('[core:changes-normalization] empty changes (or only with undefined) are empty_changes', () => {
    expect(issuesOf(() => update({}))).toEqual([{ path: ['changes'], code: 'empty_changes' }]);
    expect(issuesOf(() => update({ title: undefined, dueDate: undefined }))).toEqual([{ path: ['changes'], code: 'empty_changes' }]);
  });

  it('[core:changes-normalization] an empty title, one with only spaces, and a title above the limit are refused', () => {
    expect(issuesOf(() => update({ title: '   ' }))).toEqual([{ path: ['changes', 'title'], code: 'too_small' }]);
    expect(issuesOf(() => update({ title: 'a'.repeat(TITLE_MAX_LENGTH + 1) }))).toEqual([{ path: ['changes', 'title'], code: 'too_big' }]);
    expect(update({ title: 'a'.repeat(TITLE_MAX_LENGTH) }).changes.title).toHaveLength(TITLE_MAX_LENGTH);
  });

  it('[core:changes-normalization] a title or description that goes over the limit only after NFC is too_big', () => {
    expect(GROWS_IN_NFC.normalize('NFC')).toHaveLength(2);

    expect(issuesOf(() => update({ title: GROWS_IN_NFC.repeat(TITLE_MAX_LENGTH) }))).toEqual([
      { path: ['changes', 'title'], code: 'too_big' },
    ]);
    expect(issuesOf(() => update({ descriptionMd: GROWS_IN_NFC.repeat(DESCRIPTION_MAX_LENGTH / 2 + 1) }))).toEqual([
      { path: ['changes', 'descriptionMd'], code: 'too_big' },
    ]);
    expect(update({ descriptionMd: GROWS_IN_NFC.repeat(DESCRIPTION_MAX_LENGTH / 2) }).changes.descriptionMd).toHaveLength(
      DESCRIPTION_MAX_LENGTH,
    );
    expect(issuesOf(() => update({ descriptionMd: 'a'.repeat(DESCRIPTION_MAX_LENGTH + 1) }))).toEqual([
      { path: ['changes', 'descriptionMd'], code: 'too_big' },
    ]);
  });

  it('[core:changes-normalization] NUL in the title or in the description is invalid_character', () => {
    expect(issuesOf(() => update({ title: 'a\u0000b', descriptionMd: 'c\u0000' }))).toEqual([
      { path: ['changes', 'title'], code: 'invalid_character' },
      { path: ['changes', 'descriptionMd'], code: 'invalid_character' },
    ]);
  });

  it('[core:changes-normalization] a negative, fractional or over-limit estimate, and an invalid date, are refused', () => {
    expect(issuesOf(() => update({ estimateMinutes: -1 }))).toEqual([{ path: ['changes', 'estimateMinutes'], code: 'too_small' }]);
    expect(issuesOf(() => update({ estimateMinutes: 1.5 }))).toEqual([{ path: ['changes', 'estimateMinutes'], code: 'invalid_type' }]);
    expect(issuesOf(() => update({ estimateMinutes: ESTIMATE_MAX_MINUTES + 1 }))).toEqual([
      { path: ['changes', 'estimateMinutes'], code: 'too_big' },
    ]);
    expect(issuesOf(() => update({ dueDate: '2026-02-30' }))).toEqual([{ path: ['changes', 'dueDate'], code: 'invalid_format' }]);
    expect(update({ estimateMinutes: 0 }).changes).toEqual({ estimateMinutes: 0 });
  });

  it('[core:task-locator-in-writes] the task is its locator in the normalized request: the id as it came (so its hash is the one from before) or the ref', () => {
    const changes = { priority: 'high' };
    expect(normalizeUpdateTaskInput({ taskId: 'TASK-12', expectedRevision: 3, changes }).taskId).toBe('TASK-12');
    expect(normalizeUpdateTaskInput({ taskId: TASK.toUpperCase(), expectedRevision: 3, changes }).taskId).toBe(TASK.toUpperCase());
    expect(update(changes).taskId).toBe(TASK);
    expect(requestHash(UPDATE_TASK_OPERATION, normalizeUpdateTaskInput({ taskId: 'TASK-12', expectedRevision: 3, changes }))).not.toBe(
      requestHash(UPDATE_TASK_OPERATION, update(changes)),
    );
    const withRef = issuesOf(() => normalizeUpdateTaskInput({ taskId: 'TASK-12', expectedRevision: 3, changes: {} }));
    expect(withRef).toEqual(issuesOf(() => update({})));
    expect(withRef).toEqual([{ path: ['changes'], code: 'empty_changes' }]);
  });

  it('[core:changes-normalization] an invalid expected revision and taskId point to their own fields', () => {
    expect(issuesOf(() => update({ priority: 'high' }, 0))).toEqual([{ path: ['expectedRevision'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeUpdateTaskInput({ taskId: 'TASK-01', expectedRevision: 1, changes: { priority: 'high' } }))).toEqual([
      { path: ['taskId'], code: 'invalid_format' },
    ]);
  });
});

describe('[core:update-hash] hash of the update request', () => {
  const hashOf = (changes: unknown, expectedRevision = 3) => requestHash(UPDATE_TASK_OPERATION, update(changes, expectedRevision));

  it('[core:update-hash] is stable with the order of the keys and with the title normalization', () => {
    expect(hashOf({ dueDate: '2026-12-01', title: '  Plan ahead ', priority: 'urgent' })).toBe(
      hashOf({ priority: 'urgent', title: 'Plan ahead', dueDate: '2026-12-01' }),
    );
    expect(hashOf({ title: DECOMPOSED })).toBe(hashOf({ title: 'Café' }));
  });

  it('[core:update-hash] absent and null are different requests', () => {
    const absent = hashOf({ title: 'Plan ahead' });

    for (const field of ['priority', 'startDate', 'dueDate', 'assigneeActorId', 'estimateMinutes']) {
      expect(hashOf({ title: 'Plan ahead', [field]: null })).not.toBe(absent);
    }
    expect(hashOf({ title: 'Plan ahead', descriptionMd: null })).not.toBe(absent);
  });

  it('[core:update-hash] a null description and an empty description are the same normalized request', () => {
    expect(hashOf({ descriptionMd: null })).toBe(hashOf({ descriptionMd: '' }));
  });

  it('[core:update-hash] does not include trace_id: the same request in another trace has the same hash', () => {
    const plain = requestHash(UPDATE_TASK_OPERATION, update({ title: 'Plan ahead' }));
    const withTrace = requestHash(
      UPDATE_TASK_OPERATION,
      normalizeUpdateTaskInput({ taskId: TASK, expectedRevision: 3, changes: { title: 'Plan ahead' }, trace_id: 'a'.repeat(32) }),
    );

    expect(withTrace).toBe(plain);
  });

  it('[core:update-hash] changes with the expected revision, the task, the contract version, the operation and each value', () => {
    const normalized = update({ title: 'Plan ahead' });
    const base = requestHash(UPDATE_TASK_OPERATION, normalized);

    expect(hashOf({ title: 'Plan ahead' }, 4)).not.toBe(base);
    expect(requestHash(UPDATE_TASK_OPERATION, { ...normalized, taskId: STATUS })).not.toBe(base);
    expect(requestHash(UPDATE_TASK_OPERATION, normalized, CONTRACT_VERSION + 1)).not.toBe(base);
    expect(requestHash(CREATE_TASK_OPERATION, normalized)).not.toBe(base);
    expect(hashOf({ title: 'Plan ahead!' })).not.toBe(base);
    expect(hashOf({ title: 'Plan ahead', priority: 'high' })).not.toBe(hashOf({ title: 'Plan ahead', priority: 'normal' }));
  });
});

describe('[core:field-diff] fields that actually change', () => {
  it('[core:field-diff] only the changed fields enter, with the value before and after', () => {
    expect(diffTaskChanges(current(), { title: 'Brand new title', priority: 'urgent', estimateMinutes: 30 })).toEqual({
      before: { title: 'Review contract', priority: 'normal' },
      after: { title: 'Brand new title', priority: 'urgent' },
    });
  });

  it('[core:field-diff] a field equal to the current value does not count, and with no change at all the diff is empty', () => {
    expect(diffTaskChanges(current(), { ...CURRENT })).toEqual({ before: {}, after: {} });
    expect(diffTaskChanges(current({ descriptionMd: '' }), { descriptionMd: '' })).toEqual({ before: {}, after: {} });
    expect(diffTaskChanges(current({ assigneeActorId: null }), { assigneeActorId: null })).toEqual({ before: {}, after: {} });
  });

  it('[core:field-diff] clearing with null is a change, and filling in what was null is too', () => {
    expect(diffTaskChanges(current(), { priority: null, dueDate: null })).toEqual({
      before: { priority: 'normal', dueDate: '2026-11-20' },
      after: { priority: null, dueDate: null },
    });
    expect(diffTaskChanges(current({ estimateMinutes: null }), { estimateMinutes: 0 })).toEqual({
      before: { estimateMinutes: null },
      after: { estimateMinutes: 0 },
    });
  });

  it('[core:field-diff] each of the nine fields is compared', () => {
    const everything = {
      title: 'Another',
      descriptionMd: 'Another text',
      statusId: OTHER_STATUS,
      priority: 'high',
      taskType: 'research',
      startDate: '2026-11-11',
      dueDate: '2026-11-21',
      assigneeActorId: ACTOR,
      estimateMinutes: 31,
    } as const;
    const diff = diffTaskChanges(current(), update(everything).changes);

    expect(diff.after).toEqual(everything);
    expect(diff.before).toEqual(CURRENT);
    expect(Object.keys(diff.after)).toEqual(Object.keys(CURRENT));
  });
});

describe('update_task dates with the merged state', () => {
  it('without a date change, nothing to check', () => {
    expect(mergedDateIssues(current({ startDate: '2026-12-31', dueDate: '2026-01-01' }), { title: 'x' })).toEqual([]);
  });

  it('a new start after the current due date points to the start', () => {
    expect(mergedDateIssues(current(), { startDate: '2026-11-21' })).toEqual([
      { path: ['changes', 'startDate'], code: 'start_after_due' },
    ]);
    expect(mergedDateIssues(current(), { startDate: '2026-11-20' })).toEqual([]);
  });

  it('a new due date before the current start points to the due date', () => {
    expect(mergedDateIssues(current(), { dueDate: '2026-11-09' })).toEqual([{ path: ['changes', 'dueDate'], code: 'start_after_due' }]);
    expect(mergedDateIssues(current(), { dueDate: '2026-11-10' })).toEqual([]);
  });

  it('the two new dates are checked against each other, and clearing one of them frees the other', () => {
    expect(mergedDateIssues(current(), { startDate: '2026-12-02', dueDate: '2026-12-01' })).toEqual([
      { path: ['changes', 'startDate'], code: 'start_after_due' },
    ]);
    expect(mergedDateIssues(current(), { startDate: '2026-12-01', dueDate: '2026-12-02' })).toEqual([]);
    expect(mergedDateIssues(current(), { startDate: '2027-01-01', dueDate: null })).toEqual([]);
    expect(mergedDateIssues(current(), { startDate: null, dueDate: '2026-01-01' })).toEqual([]);
  });
});
