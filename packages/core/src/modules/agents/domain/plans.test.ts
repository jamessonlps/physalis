import {
  ActorId,
  conflict,
  FieldId,
  ListId,
  notFound,
  PlanId,
  StatusId,
  TagId,
  TaskId,
  TaskRef,
  validation,
  type DomainError,
  type PlanLabels,
  type PlanOperation,
} from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import type { BulkTaskState } from '../../tasks/domain/bulk-update.ts';
import { joinListPath } from '../../hierarchy/domain/list-path.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  appliedOutcome,
  effectivePlanState,
  failedOutcome,
  failureCode,
  moveStatusMap,
  normalizeListPlansInput,
  normalizeProposePlanInput,
  planDecision,
  planExpiresAt,
  planHash,
  planUpdateOperation,
  proposeRequestHash,
  repeatedTaskIssues,
  sortOperations,
  tagsAfter,
  updateGroups,
  withResolvedTasks,
  type PlanTaskNow,
} from './plans.ts';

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
const DEST_OPEN = StatusId.parse(uuid(711));
const DEST_DONE = StatusId.parse(uuid(712));
const LIST_A = ListId.parse(uuid(801));
const LIST_B = ListId.parse(uuid(802));
const ACTOR = ActorId.parse(uuid(901));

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

const LABELS: PlanLabels = { tasks: { [T1]: { ref: TaskRef.parse('TASK-1'), title: 'One item' } }, lists: {}, statuses: {}, actors: {}, tags: {}, fields: {}, options: {} };
const archiveOp = (taskId: TaskId, expectedRevision = 2): PlanOperation => ({ kind: 'archive', taskId, expectedRevision, subtaskCount: 0 });

describe('[core:task-locator-in-writes] the plan tasks by id or by ref', () => {
  it('[core:task-locator-in-writes] the proposal keeps each task as it came (id or ref), in order, and refuses the same text twice at the repeated item', () => {
    const mixed = normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: ['TASK-5', T1, 'TASK-2'] });
    expect(mixed).toEqual({ kind: 'archive', title: 'A', taskIds: ['TASK-5', T1, 'TASK-2'] });
    expect(normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: ['TASK-5'], changes: { priority: 'high' } }).taskIds).toEqual(['TASK-5']);
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: ['TASK-5', T1, 'TASK-5'] }))).toEqual(
      validation([{ path: ['taskIds', 2], code: 'duplicate_task' }]),
    );
  });

  it('[core:task-locator-in-writes] the same task named by its id and by its ref is a repetition once found, at the item that repeats it', () => {
    expect(repeatedTaskIssues([T1, T2])).toEqual([]);
    expect(repeatedTaskIssues([T1, T2, T1, T1])).toEqual([
      { path: ['taskIds', 2], code: 'duplicate_task' },
      { path: ['taskIds', 3], code: 'duplicate_task' },
    ]);
  });

  it('[core:task-locator-in-writes] the resolved proposal is the same request with the ids found, for each kind', () => {
    const resolved = [T2, T1];
    expect(withResolvedTasks(normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: ['TASK-2', 'TASK-1'] }), resolved)).toEqual({ kind: 'archive', title: 'A', taskIds: resolved });
    expect(withResolvedTasks(normalizeProposePlanInput({ kind: 'move', title: 'M', taskIds: ['TASK-2', T1], toListId: LIST_B }), resolved)).toEqual({
      kind: 'move',
      title: 'M',
      taskIds: resolved,
      toListId: LIST_B,
    });
  });

  it('[core:task-locator-in-writes] a request by ref and one by id are two requests for the hash (each as it was sent)', () => {
    const byRef = normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: ['TASK-1'] });
    const byId = normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: [T1] });
    expect(proposeRequestHash(byRef)).not.toBe(proposeRequestHash(byId));
    expect(proposeRequestHash(byId)).toBe(proposeRequestHash(normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: [T1] })));
  });
});

describe('[core:plan-normalization] the proposal and the normalized operations', () => {
  it('[core:plan-normalization] the proposal puts the title in NFC, refuses a repeated task and applies the batch rules to the changes', () => {
    const archive = normalizeProposePlanInput({ kind: 'archive', title: ' Café ', taskIds: [T2, T1] });
    expect(archive).toEqual({ kind: 'archive', title: 'Café', taskIds: [T2, T1] });
    expect(normalizeProposePlanInput({ kind: 'move', title: 'M', taskIds: [T1], toListId: LIST_B })).toEqual({ kind: 'move', title: 'M', taskIds: [T1], toListId: LIST_B });
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'archive', title: 'A', taskIds: [T1, T2, T1] }))).toEqual(
      validation([{ path: ['taskIds', 2], code: 'duplicate_task' }]),
    );
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'archive', title: 'A\u0000', taskIds: [T1] }))).toEqual(validation([{ path: ['title'], code: 'invalid_text' }]));
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: {} }))).toEqual(
      validation([{ path: ['changes'], code: 'empty_changes' }]),
    );
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { addTagIds: [TAG_A], removeTagIds: [TAG_A] } }))).toEqual(
      validation([{ path: ['changes', 'addTagIds', 0], code: 'tag_in_both' }]),
    );
    expect(failureOf(() => normalizeProposePlanInput({ kind: 'move', title: 'M', taskIds: [T1] }))).toEqual(validation([{ path: ['toListId'], code: 'invalid_type' }]));
    const bulk = normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { priority: 'high', removeTagIds: [TAG_B, TAG_A] } });
    expect(bulk).toEqual({
      kind: 'bulk_update',
      title: 'L',
      taskIds: [T1],
      changes: { core: { priority: 'high' }, addTagIds: [], removeTagIds: [TAG_A, TAG_B], fields: [] },
    });
    const withField = (index: number) => {
      const fields = index === 0 ? [{ fieldId: F1, value: 'a' }] : [{ fieldId: F1, value: 'a' }, { fieldId: F1, value: 'a' }];
      return normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { fields } });
    };
    expect(proposeRequestHash(withField(0))).toBe(proposeRequestHash(withField(1)));
    expect(proposeRequestHash(archive)).not.toBe(proposeRequestHash({ ...archive, title: 'Another' }));
    expect(proposeRequestHash(archive)).not.toBe(proposeRequestHash({ kind: 'move', title: archive.title, taskIds: archive.taskIds, toListId: LIST_B }));
  });

  it('[core:plan-normalization] operations in id order, one per task', () => {
    expect(sortOperations([archiveOp(T3), archiveOp(T1), archiveOp(T2)]).map((operation) => operation.taskId)).toEqual([T1, T2, T3]);
  });

  it('[core:plan-normalization] the change operation carries only what has an effect on the task, and the values from before', () => {
    const changes = normalizeProposePlanInput({
      kind: 'bulk_update',
      title: 'L',
      taskIds: [T1],
      changes: { priority: 'high', taskType: 'task', addTagIds: [TAG_A, TAG_C], removeTagIds: [TAG_B], fields: [{ fieldId: F1, value: 'text' }, { fieldId: F2, value: 5 }] },
    });
    if (changes.kind !== 'bulk_update') throw new Error('kind');
    const writes = [
      { fieldId: F1, value: 'text' },
      { fieldId: F2, value: 5 },
    ];
    const operation = planUpdateOperation(state(), changes.changes, writes);
    expect(operation).toEqual({
      kind: 'operation',
      changes: { priority: 'high', addTagIds: [TAG_C], removeTagIds: [TAG_B], fields: [{ fieldId: F2, value: 5 }] },
      before: { priority: 'normal', tagIds: [TAG_A, TAG_B], fields: { [F2]: null } },
    });
    const core = normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { statusId: DONE, assigneeActorId: ACTOR } });
    if (core.kind !== 'bulk_update') throw new Error('kind');
    expect(planUpdateOperation(state(), core.changes, [])).toEqual({
      kind: 'operation',
      changes: { statusId: DONE, assigneeActorId: ACTOR },
      before: { statusId: OPEN, assigneeActorId: null },
    });
    const same = normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { priority: 'normal', addTagIds: [TAG_A] } });
    if (same.kind !== 'bulk_update') throw new Error('kind');
    expect(planUpdateOperation(state(), same.changes, [])).toEqual({ kind: 'refused', code: 'plan_no_effect' });
    const late = normalizeProposePlanInput({ kind: 'bulk_update', title: 'L', taskIds: [T1], changes: { startDate: '2026-12-01' } });
    if (late.kind !== 'bulk_update') throw new Error('kind');
    expect(planUpdateOperation(state(), late.changes, [])).toEqual({ kind: 'refused', code: 'start_after_due' });
    expect(tagsAfter([TAG_A, TAG_B], { addTagIds: [TAG_C], removeTagIds: [TAG_B] })).toEqual([TAG_A, TAG_C]);
    expect(tagsAfter([TAG_A], {})).toEqual([TAG_A]);
  });

  it('[core:plan-normalization] the hash is stable across key order and changes with any operation or label', () => {
    const operations: PlanOperation[] = [archiveOp(T1), archiveOp(T2)];
    const base = planHash({ kind: 'archive', title: 'A', operations, labels: LABELS });
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    const reordered = { options: {}, fields: {}, tags: {}, actors: {}, statuses: {}, lists: {}, tasks: LABELS.tasks };
    const shuffled: PlanOperation[] = operations.map((operation) => ({ subtaskCount: 0, expectedRevision: 2, taskId: operation.taskId, kind: 'archive' }));
    expect(planHash({ labels: reordered, operations: shuffled, title: 'A', kind: 'archive' })).toBe(base);
    expect(planHash({ kind: 'archive', title: 'A', operations: [archiveOp(T1), archiveOp(T2, 3)], labels: LABELS })).not.toBe(base);
    expect(planHash({ kind: 'archive', title: 'A', operations: [archiveOp(T1)], labels: LABELS })).not.toBe(base);
    expect(planHash({ kind: 'archive', title: 'B', operations, labels: LABELS })).not.toBe(base);
    expect(planHash({ kind: 'archive', title: 'A', operations, labels: { ...LABELS, lists: { [LIST_A]: 'Space › List' } } })).not.toBe(base);
    expect(planHash({ kind: 'archive', title: 'A', operations, labels: { ...LABELS, tasks: { [T1]: { ref: TaskRef.parse('TASK-1'), title: 'Other' } } } })).not.toBe(base);
  });

  it('[core:plan-normalization] list path, validity, batch grouping and the move\'s status map', () => {
    expect(joinListPath('Product', ['Q4'], 'Backlog')).toBe('Product › Q4 › Backlog');
    expect(joinListPath('Product', [], 'Backlog')).toBe('Product › Backlog');
    expect(joinListPath('Product', ['Q4', 'Week 1', 'Day', 'Morning'], 'Backlog')).toBe('Product › Q4 › Week 1 › Day › Morning › Backlog');
    expect(planExpiresAt(new Date('2026-11-19T12:00:00.000Z')).toISOString()).toBe('2026-11-19T12:15:00.000Z');
    const update = (taskId: TaskId, changes: Record<string, unknown>): PlanOperation => ({ kind: 'update', taskId, expectedRevision: 2, changes, before: {} });
    const groups = updateGroups([update(T1, { priority: 'high', taskType: 'bug' }), archiveOp(T3), update(T2, { taskType: 'bug', priority: 'high' }), update(T3, { priority: 'low' })]);
    expect(groups).toEqual([
      { changes: { priority: 'high', taskType: 'bug' }, tasks: [{ taskId: T1, expectedRevision: 2 }, { taskId: T2, expectedRevision: 2 }] },
      { changes: { priority: 'low' }, tasks: [{ taskId: T3, expectedRevision: 2 }] },
    ]);
    const move: PlanOperation = { kind: 'move', taskId: T1, expectedRevision: 1, subtaskCount: 1, fromListId: LIST_A, toListId: LIST_B, fromStatusId: OPEN, toStatusId: DEST_OPEN };
    const review = StatusId.parse(uuid(703));
    const map = moveStatusMap(
      [move],
      [
        { id: OPEN, group: 'not_started' },
        { id: DONE, group: 'closed' },
        { id: review, group: 'active' },
      ],
      [
        { id: DEST_OPEN, group: 'not_started', isDefault: false },
        { id: StatusId.parse(uuid(713)), group: 'not_started', isDefault: true },
        { id: DEST_DONE, group: 'closed', isDefault: true },
      ],
    );
    expect(map).toEqual([
      { fromStatusId: OPEN, toStatusId: DEST_OPEN },
      { fromStatusId: DONE, toStatusId: DEST_DONE },
    ]);
  });
});

describe('[core:plan-outcome] the decision and the outcome', () => {
  const now = new Date('2026-11-19T12:00:00.000Z');
  const before = new Date('2026-11-19T11:59:59.999Z');
  const after = new Date('2026-11-19T12:00:00.001Z');

  it('[core:plan-outcome] a non-pending plan stays as it is; a pending one past due expires (including at the exact instant); a valid one is decided', () => {
    for (const state of ['applied', 'rejected', 'expired', 'conflict', 'failed'] as const) {
      expect(planDecision(state, before, now)).toBe('unchanged');
      expect(planDecision(state, after, now)).toBe('unchanged');
      expect(effectivePlanState(state, before, now)).toBe(state);
    }
    expect(planDecision('pending', before, now)).toBe('expire');
    expect(planDecision('pending', now, now)).toBe('expire');
    expect(planDecision('pending', after, now)).toBe('decide');
    expect(effectivePlanState('pending', now, now)).toBe('expired');
    expect(effectivePlanState('pending', after, now)).toBe('pending');
  });

  const fresh = (revision: number): PlanTaskNow => ({ revision, archived: false, actorId: null, at: null });

  it('[core:plan-outcome] the conflict comes before the failure and lists only the tasks that changed, with author and time', () => {
    const operations = [archiveOp(T1, 2), archiveOp(T2, 4), archiveOp(T3, 1)];
    const changed: PlanTaskNow = { revision: 5, archived: false, actorId: ACTOR, at: '2026-11-19T11:00:00.000Z' };
    const current = new Map([
      [T1, fresh(2)],
      [T2, changed],
      [T3, fresh(1)],
    ]);
    expect(failedOutcome(operations, current, validation([{ path: ['statusMap'], code: 'status_mapping' }]))).toEqual({
      kind: 'conflict',
      tasks: [{ taskId: T2, expectedRevision: 4, currentRevision: 5, archived: false, actorId: ACTOR, at: '2026-11-19T11:00:00.000Z' }],
    });
  });

  it('[core:plan-outcome] an archived task (even at the expected revision) and a vanished task are a conflict', () => {
    const operations = [archiveOp(T1, 2), archiveOp(T2, 4)];
    const current = new Map<string, PlanTaskNow>([[T1, { revision: 2, archived: true, actorId: ACTOR, at: '2026-11-19T11:00:00.000Z' }]]);
    expect(failedOutcome(operations, current, conflict('revision'))).toEqual({
      kind: 'conflict',
      tasks: [
        { taskId: T1, expectedRevision: 2, currentRevision: 2, archived: true, actorId: ACTOR, at: '2026-11-19T11:00:00.000Z' },
        { taskId: T2, expectedRevision: 4, currentRevision: null, archived: false, actorId: null, at: null },
      ],
    });
  });

  it('[core:plan-outcome] with no changed task, the failure carries the domain error code', () => {
    const operations = [archiveOp(T1, 2)];
    const current = new Map([[T1, fresh(2)]]);
    expect(failedOutcome(operations, current, validation([{ path: ['statusMap'], code: 'status_mapping' }]))).toEqual({ kind: 'failed', code: 'status_mapping' });
    expect(failedOutcome(operations, current, notFound('list'))).toEqual({ kind: 'failed', code: 'list_not_found' });
    expect(failureCode(conflict('revision'))).toBe('revision');
    expect(failureCode({ kind: 'forbidden' })).toBe('forbidden');
  });

  it('[core:plan-outcome] applied carries the operations, the changed tasks and the created occurrences', () => {
    expect(appliedOutcome(2, 5, [TaskRef.parse('TASK-9')])).toEqual({ kind: 'applied', operations: 2, tasks: 5, spawnedRefs: ['TASK-9'] });
    expect(appliedOutcome(1, 1, [])).toEqual({ kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] });
  });

  it('[core:plan-outcome] the plans page: filter, limit and cursor tied to the filter', () => {
    const pending = normalizeListPlansInput({ state: 'pending' });
    expect(pending).toMatchObject({ state: 'pending', limit: 50, after: null });
    expect(normalizeListPlansInput({ limit: 3 })).toMatchObject({ state: null, limit: 3, after: null });
    const key = { c: '2026-11-19T12:00:00.123456Z', id: PlanId.parse(uuid(1000)) };
    const cursor = encodeCursor(pending.queryHash, key);
    expect(normalizeListPlansInput({ state: 'pending', cursor }).after).toEqual(key);
    expect(normalizeListPlansInput({ state: 'pending', cursor: null }).after).toBeNull();
    expect(failureOf(() => normalizeListPlansInput({ state: 'applied', cursor }))).toEqual(validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]));
    expect(failureOf(() => normalizeListPlansInput({ limit: 51 }))).toEqual(validation([{ path: ['limit'], code: 'too_big' }]));
  });
});
