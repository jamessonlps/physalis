import { FieldId, StatusId, TagId, TaskId, TaskRef, type DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  BULK_UPDATE_TASKS_OPERATION,
  bulkActivityPayload,
  bulkIndexTargets,
  bulkSkipError,
  BulkRecordSide,
  bulkRequestHash,
  finalTagIds,
  normalizeBulkChanges,
  normalizeBulkUpdateInput,
  normalizeUndoBulkInput,
  planBulkTask,
  planUndoBulkTask,
  UNDO_BULK_UPDATE_TASKS_OPERATION,
  undoBulkIndexTargets,
  type BulkRecord,
  type BulkTaskState,
  type UndoBulkCatalog,
} from './bulk-update.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { activityChanges } from './task-activity.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const T1 = TaskId.parse(uuid(1));
const T2 = TaskId.parse(uuid(2));
const T3 = TaskId.parse(uuid(3));
const TAG_A = TagId.parse(uuid(501));
const TAG_B = TagId.parse(uuid(502));
const TAG_C = TagId.parse(uuid(503));
const F1 = FieldId.parse(uuid(601));
const F2 = FieldId.parse(uuid(602));
const OPEN = StatusId.parse(uuid(701));
const DONE = StatusId.parse(uuid(702));

function failureOf(run: () => unknown): DomainError {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('did not throw');
}

function state(overrides: Partial<BulkTaskState> = {}): BulkTaskState {
  return {
    id: T1,
    ref: TaskRef.parse('TASK-1'),
    revision: 3,
    archived: false,
    inList: true,
    values: {
      title: 'Task',
      descriptionMd: '',
      statusId: OPEN,
      priority: 'normal',
      taskType: 'task',
      startDate: '2026-11-10',
      dueDate: '2026-11-20',
      assigneeActorId: null,
      estimateMinutes: null,
    },
    tagIds: [TAG_A, TAG_B],
    fields: { [F1]: 'text' },
    ...overrides,
  };
}

const NO_TAGS = { addTagIds: [], removeTagIds: [] } as const;

describe('[core:batch-normalization] the normalized batch request', () => {
  it('[core:batch-normalization] tasks in id order; a repeat with the same revision counts once', () => {
    const request = normalizeBulkUpdateInput({
      tasks: [
        { taskId: T3, expectedRevision: 1 },
        { taskId: T1, expectedRevision: 2 },
        { taskId: T3, expectedRevision: 1 },
      ],
      changes: { priority: 'high' },
    });
    expect(request.tasks).toEqual([
      { taskId: T1, expectedRevision: 2 },
      { taskId: T3, expectedRevision: 1 },
    ]);
    expect(request.changes).toEqual({ core: { priority: 'high' }, addTagIds: [], removeTagIds: [], fields: [] });
  });

  it('[core:batch-normalization] each core field passes through as received, including null', () => {
    const core = { statusId: DONE, priority: null, taskType: 'bug', startDate: null, dueDate: '2026-12-01', assigneeActorId: null, estimateMinutes: 15 };
    expect(normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: core }).changes.core).toEqual(core);
  });

  it('[core:batch-normalization] the same task with another revision is duplicate_task on repeat', () => {
    const error = failureOf(() =>
      normalizeBulkUpdateInput({
        tasks: [
          { taskId: T1, expectedRevision: 1 },
          { taskId: T1, expectedRevision: 2 },
        ],
        changes: { priority: 'high' },
      }),
    );
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['tasks', 1, 'taskId'], code: 'duplicate_task' }] });
  });

  it('[core:batch-normalization] tags without repetition and fields by id; the same field with another value is duplicate_field', () => {
    const request = normalizeBulkUpdateInput({
      tasks: [{ taskId: T1, expectedRevision: 1 }],
      changes: {
        addTagIds: [TAG_B, TAG_A, TAG_B],
        removeTagIds: [TAG_C, TAG_C],
        fields: [
          { fieldId: F2, value: 3 },
          { fieldId: F1, value: 'x' },
          { fieldId: F2, value: 3 },
        ],
      },
    });
    expect(request.changes.addTagIds).toEqual([TAG_B, TAG_A]);
    expect(request.changes.removeTagIds).toEqual([TAG_C]);
    expect(request.changes.fields).toEqual([
      { fieldId: F1, value: 'x', index: 1 },
      { fieldId: F2, value: 3, index: 0 },
    ]);
    const error = failureOf(() =>
      normalizeBulkUpdateInput({
        tasks: [{ taskId: T1, expectedRevision: 1 }],
        changes: {
          fields: [
            { fieldId: F1, value: 'x' },
            { fieldId: F1, value: 'y' },
          ],
        },
      }),
    );
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['changes', 'fields', 1, 'fieldId'], code: 'duplicate_field' }] });
  });

  it('[core:batch-normalization] the changes alone normalize as the batch does (the plan uses them), and report together, in the batch order: the changes, the repeated tasks, the repeated fields', () => {
    const input = {
      addTagIds: [TAG_B, TAG_A, TAG_B],
      removeTagIds: [TAG_C, TAG_C],
      priority: 'high' as const,
      fields: [
        { fieldId: F2, value: 3 },
        { fieldId: F1, value: 'x' },
      ],
    };
    const alone = normalizeBulkChanges(input);
    expect(alone).toEqual(normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: input }).changes);
    expect(alone).toMatchObject({ core: { priority: 'high' }, addTagIds: [TAG_B, TAG_A], removeTagIds: [TAG_C] });
    const failure = failureOf(() =>
      normalizeBulkUpdateInput({
        tasks: [
          { taskId: T1, expectedRevision: 1 },
          { taskId: T1, expectedRevision: 2 },
        ],
        changes: { addTagIds: [TAG_A], removeTagIds: [TAG_A], fields: [{ fieldId: F1, value: 'x' }, { fieldId: F1, value: 'y' }] },
      }),
    );
    expect(failure).toEqual({
      kind: 'validation',
      issues: [
        { path: ['changes', 'addTagIds', 0], code: 'tag_in_both' },
        { path: ['tasks', 1, 'taskId'], code: 'duplicate_task' },
        { path: ['changes', 'fields', 1, 'fieldId'], code: 'duplicate_field' },
      ],
    });
    expect(failureOf(() => normalizeBulkChanges({}))).toEqual({ kind: 'validation', issues: [{ path: ['changes'], code: 'empty_changes' }] });
  });

  it('[core:batch-normalization] no change is empty_changes, a tag in both lists is tag_in_both, and a title is refused', () => {
    expect(failureOf(() => normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: {} }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes'], code: 'empty_changes' }],
    });
    expect(failureOf(() => normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: { addTagIds: [TAG_A], removeTagIds: [TAG_A] } }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'addTagIds', 0], code: 'tag_in_both' }],
    });
    expect(failureOf(() => normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: { title: 'x' } }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes'], code: 'unrecognized_keys' }],
    });
  });

  it('[core:batch-normalization] the hash is stable: the order of the tasks, the repeats, the tags to remove and the fields does not change the hash', () => {
    const a = normalizeBulkUpdateInput({
      tasks: [
        { taskId: T1, expectedRevision: 1 },
        { taskId: T2, expectedRevision: 1 },
      ],
      changes: { priority: 'high', removeTagIds: [TAG_A, TAG_B], fields: [{ fieldId: F1, value: 'x' }, { fieldId: F2, value: 1 }] },
    });
    const b = normalizeBulkUpdateInput({
      tasks: [
        { taskId: T2, expectedRevision: 1 },
        { taskId: T1, expectedRevision: 1 },
        { taskId: T2, expectedRevision: 1 },
      ],
      changes: { removeTagIds: [TAG_B, TAG_A], fields: [{ fieldId: F2, value: 1 }, { fieldId: F1, value: 'x' }], priority: 'high' },
    });
    expect(bulkRequestHash(a)).toBe(bulkRequestHash(b));
    const other = normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: { priority: 'normal' } });
    expect(bulkRequestHash(other)).not.toBe(bulkRequestHash(a));
    const addOrder = normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: { addTagIds: [TAG_A, TAG_B] } });
    const addOther = normalizeBulkUpdateInput({ tasks: [{ taskId: T1, expectedRevision: 1 }], changes: { addTagIds: [TAG_B, TAG_A] } });
    expect(bulkRequestHash(addOrder)).not.toBe(bulkRequestHash(addOther));
  });

  it('[core:batch-normalization] the undo: steps in id order, a repeated one counts once, and another revision is duplicate_task', () => {
    expect(
      normalizeUndoBulkInput({
        steps: [
          { taskId: T2, revision: 2 },
          { taskId: T1, revision: 4 },
          { taskId: T2, revision: 2 },
        ],
      }),
    ).toEqual({
      steps: [
        { taskId: T1, revision: 4 },
        { taskId: T2, revision: 2 },
      ],
    });
    expect(
      failureOf(() =>
        normalizeUndoBulkInput({
          steps: [
            { taskId: T1, revision: 2 },
            { taskId: T1, revision: 3 },
          ],
        }),
      ),
    ).toEqual({ kind: 'validation', issues: [{ path: ['steps', 1, 'taskId'], code: 'duplicate_task' }] });
  });
});

describe('[core:batch-plan] the plan for each task', () => {
  it('[core:batch-plan] refusals by reason: nonexistent, archived, different revision and start after the due date', () => {
    const changes = { core: { priority: 'high' as const }, ...NO_TAGS };
    expect(planBulkTask(undefined, 3, changes, [])).toEqual({ kind: 'skip', reason: 'not_found' });
    expect(planBulkTask(state({ archived: true, revision: 4 }), 3, changes, [])).toEqual({ kind: 'skip', reason: 'archived' });
    expect(planBulkTask(state(), 2, changes, [])).toEqual({ kind: 'skip', reason: 'conflict' });
    expect(planBulkTask(state({ inList: false }), 3, changes, [])).toEqual({ kind: 'skip', reason: 'conflict' });
    expect(planBulkTask(state(), 3, { core: { startDate: '2026-11-25' }, ...NO_TAGS }, [])).toEqual({ kind: 'skip', reason: 'start_after_due' });
    expect(planBulkTask(state(), 3, { core: { dueDate: '2026-11-01' }, ...NO_TAGS }, [])).toEqual({ kind: 'skip', reason: 'start_after_due' });
  });

  it('[core:batch-plan] in the all-or-nothing mode, each reason becomes its domain error', () => {
    expect(bulkSkipError('not_found', {})).toEqual({ kind: 'not_found', resource: 'task' });
    expect(bulkSkipError('archived', {})).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(bulkSkipError('conflict', {})).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(bulkSkipError('start_after_due', { startDate: '2026-12-01' })).toEqual({ kind: 'validation', issues: [{ path: ['changes', 'startDate'], code: 'start_after_due' }] });
    expect(bulkSkipError('start_after_due', { dueDate: '2026-01-01' })).toEqual({ kind: 'validation', issues: [{ path: ['changes', 'dueDate'], code: 'start_after_due' }] });
  });

  it('[core:batch-plan] the core diff carries only the fields that change, with before and after', () => {
    const plan = planBulkTask(state(), 3, { core: { priority: 'high', statusId: OPEN, dueDate: null }, ...NO_TAGS }, []);
    expect(plan).toEqual({
      kind: 'change',
      core: { before: { priority: 'normal', dueDate: '2026-11-20' }, after: { priority: 'high', dueDate: null } },
      tags: null,
      fields: null,
    });
  });

  it('[core:batch-plan] values equal to the current ones, a tag already applied, a missing tag to remove and an equal field go to unchanged', () => {
    const plan = planBulkTask(state(), 3, { core: { priority: 'normal', statusId: OPEN }, addTagIds: [TAG_A], removeTagIds: [TAG_C] }, [{ fieldId: F1, value: 'text' }]);
    expect(plan).toEqual({ kind: 'unchanged' });
    expect(planBulkTask(state({ fields: {} }), 3, { core: {}, ...NO_TAGS }, [{ fieldId: F2, value: null }])).toEqual({ kind: 'unchanged' });
  });

  it('[core:batch-plan] final tags: the current ones minus the removed ones, plus the added ones, in order', () => {
    expect(finalTagIds([TAG_A, TAG_B], [TAG_C, TAG_A], [TAG_B])).toEqual([TAG_A, TAG_C]);
    const plan = planBulkTask(state(), 3, { core: {}, addTagIds: [TAG_C], removeTagIds: [TAG_A] }, []);
    expect(plan).toEqual({ kind: 'change', core: { before: {}, after: {} }, tags: { before: [TAG_A, TAG_B], after: [TAG_B, TAG_C] }, fields: null });
  });

  it('[core:batch-plan] fields: only the ones that change, with null for empty', () => {
    const plan = planBulkTask(state(), 3, { core: {}, ...NO_TAGS }, [
      { fieldId: F1, value: null },
      { fieldId: F2, value: 5 },
    ]);
    expect(plan).toEqual({
      kind: 'change',
      core: { before: {}, after: {} },
      tags: null,
      fields: { before: { [F1]: 'text', [F2]: null }, after: { [F1]: null, [F2]: 5 } },
    });
  });
});

describe('[core:batch-activity] the batch activity and the history', () => {
  it('[core:batch-activity] the payload carries the core in the update_task format and the extra keys only when they changed', () => {
    const payload = bulkActivityPayload(
      {
        core: { before: { priority: 'normal' }, after: { priority: 'high' } },
        tags: { before: [TAG_A], after: [TAG_A, TAG_B] },
        fields: { before: { [F1]: null }, after: { [F1]: 2 } },
      },
      { taskId: T2, ref: TaskRef.parse('TASK-9') },
    );
    expect(payload).toEqual({
      before: { priority: 'normal', tagIds: [TAG_A], fields: { [F1]: null } },
      after: { priority: 'high', tagIds: [TAG_A, TAG_B], fields: { [F1]: 2 }, spawned: { taskId: T2, ref: 'TASK-9' } },
    });
    expect(bulkActivityPayload({ core: { before: {}, after: {} }, tags: null, fields: null }, null)).toEqual({ before: {}, after: {} });
  });

  it('[core:batch-activity] activityChanges shows the core of both operations and ignores tagIds, fields and spawned', () => {
    const before = { priority: 'normal', statusId: OPEN, tagIds: [TAG_A], fields: { [F1]: null } };
    const after = { statusId: DONE, priority: 'high', tagIds: [], fields: { [F1]: 1 }, spawned: { taskId: T2, ref: 'TASK-9' } };
    const expected = [
      { field: 'statusId', from: OPEN, to: DONE },
      { field: 'priority', from: 'normal', to: 'high' },
    ];
    expect(activityChanges(BULK_UPDATE_TASKS_OPERATION, before, after)).toEqual(expected);
    expect(activityChanges(UNDO_BULK_UPDATE_TASKS_OPERATION, before, after)).toEqual(expected);
    expect(activityChanges(BULK_UPDATE_TASKS_OPERATION, { tagIds: [] }, { tagIds: [TAG_A] })).toEqual([]);
    expect(activityChanges('add_tag', null, { tagId: TAG_A, name: 'Tag' })).toEqual([]);
  });
});

describe('[core:batch-undo-rules] the undo plan by revision', () => {
  const record: BulkRecord = {
    before: BulkRecordSide.parse({ priority: 'normal', tagIds: [TAG_A, TAG_B], fields: { [F1]: 'text', [F2]: uuid(801) } }),
    after: BulkRecordSide.parse({ priority: 'high', tagIds: [TAG_B], fields: { [F1]: null, [F2]: uuid(802) }, spawned: { taskId: T3, ref: 'TASK-30' } }),
  };
  const now = state({ revision: 4, values: { ...state().values, priority: 'high' }, tagIds: [TAG_B], fields: { [F2]: uuid(802) } });
  const catalog: UndoBulkCatalog = {
    tagIds: new Set([TAG_A, TAG_B]),
    activeFields: new Map([
      [F1, 'text'],
      [F2, 'dropdown'],
    ]),
    optionIds: new Set([uuid(801), uuid(802)]),
    statusIds: new Set(),
  };

  it('[core:batch-undo-rules] with the step revision and the facets as the batch left them, the core, tags and fields come back', () => {
    expect(planUndoBulkTask(now, 4, record, catalog)).toEqual({
      restore: {
        core: { before: { priority: 'high' }, after: { priority: 'normal' } },
        tagIds: [TAG_A, TAG_B],
        fields: [
          { fieldId: F1, value: 'text' },
          { fieldId: F2, value: uuid(801) },
        ],
      },
      keptOccurrence: 'TASK-30',
    });
  });

  it('[core:batch-undo-rules] a different revision, an archived task and a revision that is not from a batch stay, with the occurrence when there is one', () => {
    expect(planUndoBulkTask(now, 3, record, catalog)).toEqual({ restore: null, keptOccurrence: 'TASK-30' });
    expect(planUndoBulkTask({ ...now, archived: true }, 4, record, catalog)).toEqual({ restore: null, keptOccurrence: 'TASK-30' });
    expect(planUndoBulkTask(now, 4, undefined, catalog)).toEqual({ restore: null, keptOccurrence: null });
  });

  it('[core:batch-undo-rules] a facet changed after the batch (core, tag or field) stays', () => {
    expect(planUndoBulkTask({ ...now, values: { ...now.values, priority: 'urgent' } }, 4, record, catalog).restore).toBeNull();
    expect(planUndoBulkTask({ ...now, tagIds: [TAG_B, TAG_C] }, 4, record, catalog).restore).toBeNull();
    expect(planUndoBulkTask({ ...now, fields: { [F1]: 'other', [F2]: uuid(802) } }, 4, record, catalog).restore).toBeNull();
  });

  it('[core:batch-undo-rules] a tag, field or option from before that no longer exists makes the task stay', () => {
    expect(planUndoBulkTask(now, 4, record, { ...catalog, tagIds: new Set([TAG_B]) }).restore).toBeNull();
    expect(planUndoBulkTask(now, 4, record, { ...catalog, activeFields: new Map([[F2, 'dropdown']]) }).restore).toBeNull();
    expect(planUndoBulkTask(now, 4, record, { ...catalog, optionIds: new Set([uuid(802)]) }).restore).toBeNull();
  });

  it('[core:status-undo-deleted-status] the status from before that was deleted after the batch makes the task stay', () => {
    const closing: BulkRecord = { before: BulkRecordSide.parse({ statusId: OPEN }), after: BulkRecordSide.parse({ statusId: DONE }) };
    const closed = state({ revision: 4, values: { ...state().values, statusId: DONE } });
    expect(planUndoBulkTask(closed, 4, closing, catalog).restore).toBeNull();
    expect(planUndoBulkTask(closed, 4, closing, { ...catalog, statusIds: new Set([OPEN]) }).restore).toEqual({
      core: { before: { statusId: DONE }, after: { statusId: OPEN } },
      tagIds: null,
      fields: [],
    });
  });

  it('[core:batch-undo-rules] a core-only batch does not check tags or fields; a before without the core field stays', () => {
    const coreOnly: BulkRecord = { before: BulkRecordSide.parse({ priority: null }), after: BulkRecordSide.parse({ priority: 'high' }) };
    const empty: UndoBulkCatalog = { tagIds: new Set(), activeFields: new Map(), optionIds: new Set(), statusIds: new Set() };
    expect(planUndoBulkTask({ ...now, tagIds: [TAG_C] }, 4, coreOnly, empty)).toEqual({
      restore: { core: { before: { priority: 'high' }, after: { priority: null } }, tagIds: null, fields: [] },
      keptOccurrence: null,
    });
    const broken: BulkRecord = { before: BulkRecordSide.parse({}), after: BulkRecordSide.parse({ priority: 'high' }) };
    expect(planUndoBulkTask(now, 4, broken, empty).restore).toBeNull();
    const tagsWithoutBefore: BulkRecord = { before: BulkRecordSide.parse({}), after: BulkRecordSide.parse({ tagIds: [TAG_B] }) };
    expect(planUndoBulkTask(now, 4, tagsWithoutBefore, catalog).restore).toBeNull();
    const fieldWithoutBefore: BulkRecord = { before: BulkRecordSide.parse({}), after: BulkRecordSide.parse({ fields: { [F2]: uuid(802) } }) };
    expect(planUndoBulkTask(now, 4, fieldWithoutBefore, catalog).restore).toEqual({ core: { before: {}, after: {} }, tagIds: null, fields: [{ fieldId: F2, value: null }] });
  });
});

describe('[core:batch-indexes-only-changed] what the batch and the undo send to reindex', () => {
  it('[core:batch-indexes-only-changed] the batch: changed tasks and occurrences created, in order and without repetition; unchanged and refused ones are not', () => {
    expect(bulkIndexTargets([])).toEqual([]);
    expect(
      bulkIndexTargets([
        { kind: 'skipped', taskId: T3 },
        { kind: 'changed', taskId: T2, spawnedId: uuid(900) },
        { kind: 'unchanged', taskId: uuid(7) },
        { kind: 'changed', taskId: T1, spawnedId: null },
        { kind: 'changed', taskId: T2, spawnedId: uuid(900) },
      ]),
    ).toEqual([T2, uuid(900), T1]);
    expect(bulkIndexTargets([{ kind: 'unchanged', taskId: T1 }, { kind: 'skipped', taskId: T2 }])).toEqual([]);
  });

  it('[core:batch-indexes-only-changed] the undo: only the restored ones, in order and without repetition; the kept ones are not', () => {
    expect(undoBulkIndexTargets([])).toEqual([]);
    expect(
      undoBulkIndexTargets([
        { id: T2, effect: 'restored' },
        { id: T1, effect: 'kept' },
        { id: T3, effect: 'restored' },
        { id: T2, effect: 'restored' },
      ]),
    ).toEqual([T2, T3]);
  });
});
