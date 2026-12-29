import { ActorId, StatusId, TaskOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { composeRestore, planSessionUndo, type SessionTaskActivity, type UndoChild, type UndoPlanInput } from './undo-session.ts';

const WORKSPACE = '019a0000-0000-7000-8000-000000003001';
const LIST = '019a0000-0000-7000-8000-000000003002';
const STATUS_OPEN = StatusId.parse('019a0000-0000-7000-8000-000000003003');
const STATUS_DONE = StatusId.parse('019a0000-0000-7000-8000-000000003004');
const AUTHOR = '019a0000-0000-7000-8000-000000003005';
const ASSIGNEE = ActorId.parse('019a0000-0000-7000-8000-000000003006');

let sequence = 0;
function uuid(): string {
  sequence += 1;
  return `019a0000-0000-7000-8000-${String(sequence).padStart(12, '0')}`;
}

function task(overrides: Partial<TaskOutput> = {}): TaskOutput {
  const id = overrides.id ?? uuid();
  return TaskOutput.parse({
    id,
    workspaceId: WORKSPACE,
    ref: `TASK-${String(sequence)}`,
    title: 'Task',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: STATUS_OPEN,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 1,
    authorActorId: AUTHOR,
    updatedByActorId: AUTHOR,
    createdAt: '2026-11-09T10:00:00.000Z',
    updatedAt: '2026-11-09T10:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function created(target: TaskOutput, revision = 1): SessionTaskActivity {
  return { id: uuid(), operation: 'create_task', itemId: target.id, before: null, revision };
}

function updated(target: TaskOutput, before: object, revision: number): SessionTaskActivity {
  return { id: uuid(), operation: 'update_task', itemId: target.id, before, revision };
}

function child(target: TaskOutput, archived = false): UndoChild {
  if (target.parentTaskId === null) throw new Error('not a subtask');
  return { id: target.id, parentTaskId: target.parentTaskId, archived };
}

function plan(input: Partial<UndoPlanInput>) {
  const result = planSessionUndo({ activities: [], tasks: [], compensated: new Set(), children: [], statusIds: new Set(), deletedIds: new Set(), ...input });
  return {
    alreadyUndone: result.alreadyUndone,
    items: result.items.map((item) => ({ ref: item.task.ref, effect: item.effect, reason: item.reason, compensated: item.compensatedActivityId })),
  };
}

describe('[core:undo-plan] undo plan from the session\'s activities and the current state', () => {
  it('[core:trash-pure-rules] the task in the "Trash" is preserved (deleted_after_session, since 27/11/2026), even with the session\'s revision, created or changed by it; the others follow the plan', () => {
    const made = task();
    const edited = task({ title: 'After' });
    const live = task();

    const result = plan({
      tasks: [made, edited, live],
      deletedIds: new Set([made.id, edited.id]),
      activities: [created(made), updated(edited, { title: 'Before' }, 1), created(live)],
    });

    expect(result.alreadyUndone).toBe(0);
    expect(result.items.map((item) => [item.ref, item.effect, item.reason])).toEqual([
      [made.ref, 'preserve', 'deleted_after_session'],
      [edited.ref, 'preserve', 'deleted_after_session'],
      [live.ref, 'archive', 'created_by_session'],
    ]);
  });

  it('[core:undo-plan] a task created by the session is archived, even if the session also changed it, with a single compensation pointing at the last activity', () => {
    const only = task();
    const changed = task({ revision: 3, title: 'After' });
    const first = created(only);
    const create = created(changed);
    const update1 = updated(changed, { title: 'Before' }, 2);
    const update2 = updated(changed, { priority: null }, 3);

    expect(plan({ tasks: [only, changed], activities: [first, create, update1, update2] })).toEqual({
      alreadyUndone: 0,
      items: [
        { ref: only.ref, effect: 'archive', reason: 'created_by_session', compensated: first.id },
        { ref: changed.ref, effect: 'archive', reason: 'created_by_session', compensated: update2.id },
      ],
    });
    const [, archived] = planSessionUndo({ activities: [first, create, update1, update2], tasks: [only, changed], compensated: new Set(), children: [], statusIds: new Set(), deletedIds: new Set() }).items;
    expect(archived?.restore).toBeNull();
  });

  it('[core:undo-plan] a task that already existed and was changed by the session is restored', () => {
    const existing = task({ revision: 4, title: 'From the session' });
    const change = updated(existing, { title: 'Original' }, 4);

    const result = planSessionUndo({ activities: [change], tasks: [existing], compensated: new Set(), children: [], statusIds: new Set(), deletedIds: new Set() });

    expect(result.items).toEqual([
      {
        task: existing,
        effect: 'restore',
        reason: 'changed_by_session',
        compensatedActivityId: change.id,
        restore: { before: { title: 'From the session' }, after: { title: 'Original' } },
        content: null,
      },
    ]);
  });

  it('[core:undo-plan] a current revision different from the one recorded in the session\'s last activity preserves the task, created or changed', () => {
    const createdThenEdited = task({ revision: 2 });
    const changedThenEdited = task({ revision: 6 });
    const create = created(createdThenEdited);
    const change = updated(changedThenEdited, { title: 'Original' }, 5);

    expect(plan({ tasks: [createdThenEdited, changedThenEdited], activities: [create, change] }).items).toEqual([
      { ref: createdThenEdited.ref, effect: 'preserve', reason: 'changed_after_session', compensated: create.id },
      { ref: changedThenEdited.ref, effect: 'preserve', reason: 'changed_after_session', compensated: change.id },
    ]);
  });

  it('[core:undo-plan] a parent created by the session with a subtask created later outside the session is a conflict; the subtask does not enter the plan', () => {
    const mother = task();
    const outside = task({ parentTaskId: mother.id });
    const create = created(mother);

    expect(plan({ tasks: [mother], activities: [create], children: [child(outside)] }).items).toEqual([
      { ref: mother.ref, effect: 'conflict', reason: 'child_created_after', compensated: create.id },
    ]);
  });

  it('[core:undo-plan] a subtask created outside the session but changed by it also prevents archiving the parent', () => {
    const mother = task();
    const outside = task({ parentTaskId: mother.id, revision: 2, title: 'From the session' });

    expect(
      plan({
        tasks: [mother, outside],
        activities: [created(mother), updated(outside, { title: 'Original' }, 2)],
        children: [child(outside)],
      }).items.map(({ ref, effect, reason }) => ({ ref, effect, reason })),
    ).toEqual([
      { ref: mother.ref, effect: 'conflict', reason: 'child_created_after' },
      { ref: outside.ref, effect: 'restore', reason: 'changed_by_session' },
    ]);
  });

  it('[core:undo-plan] subtasks created by the session are archived along with the parent, at any depth', () => {
    const mother = task();
    const daughter = task({ parentTaskId: mother.id });
    const granddaughter = task({ parentTaskId: daughter.id });

    expect(
      plan({
        tasks: [mother, daughter, granddaughter],
        activities: [created(mother), created(daughter), created(granddaughter)],
        children: [child(daughter), child(granddaughter)],
      }).items.map(({ ref, effect, reason }) => ({ ref, effect, reason })),
    ).toEqual([
      { ref: mother.ref, effect: 'archive', reason: 'created_by_session' },
      { ref: daughter.ref, effect: 'archive', reason: 'created_by_session' },
      { ref: granddaughter.ref, effect: 'archive', reason: 'created_by_session' },
    ]);
  });

  it('[core:undo-plan] a session subtask edited later stays, and the parent becomes a child_kept conflict; the outside grandchild raises the conflict up to the grandparent', () => {
    const mother = task();
    const kept = task({ parentTaskId: mother.id, revision: 2 });
    const grandmother = task();
    const middle = task({ parentTaskId: grandmother.id });
    const outsideGranddaughter = task({ parentTaskId: middle.id });

    expect(
      plan({
        tasks: [mother, kept, grandmother, middle],
        activities: [created(mother), created(kept), created(grandmother), created(middle)],
        children: [child(kept), child(middle), child(outsideGranddaughter)],
      }).items.map(({ ref, effect, reason }) => ({ ref, effect, reason })),
    ).toEqual([
      { ref: mother.ref, effect: 'conflict', reason: 'child_kept' },
      { ref: kept.ref, effect: 'preserve', reason: 'changed_after_session' },
      { ref: grandmother.ref, effect: 'conflict', reason: 'child_kept' },
      { ref: middle.ref, effect: 'conflict', reason: 'child_created_after' },
    ]);
  });

  it('[core:undo-plan] an outside subtask takes precedence over the session subtask that stays: the reason is child_created_after', () => {
    const mother = task();
    const kept = task({ parentTaskId: mother.id, revision: 3 });
    const outside = task({ parentTaskId: mother.id });

    expect(
      plan({ tasks: [mother, kept], activities: [created(mother), created(kept)], children: [child(kept), child(outside)] }).items[0],
    ).toMatchObject({ effect: 'conflict', reason: 'child_created_after' });
  });

  it('[core:undo-plan] a subtask already archived does not prevent archiving the parent', () => {
    const mother = task();
    const archived = task({ parentTaskId: mother.id });

    expect(plan({ tasks: [mother], activities: [created(mother)], children: [child(archived, true)] }).items).toMatchObject([
      { effect: 'archive', reason: 'created_by_session' },
    ]);
  });

  it('[core:undo-plan] a task already compensated leaves the list and enters the count; the compensation points at the session\'s last activity', () => {
    const undone = task({ revision: 3 });
    const pending = task({ revision: 2, title: 'From the session' });
    const last = updated(undone, { title: 'B' }, 2);
    const compensatedTask = [created(undone), last];

    expect(
      plan({
        tasks: [undone, pending],
        activities: [...compensatedTask, updated(pending, { title: 'Original' }, 2)],
        compensated: new Set([last.id]),
      }),
    ).toMatchObject({ alreadyUndone: 1, items: [{ ref: pending.ref, effect: 'restore' }] });
  });

  it('[core:undo-plan] a restore that would leave the start after the due date is a dates_out_of_order conflict', () => {
    const target = task({ revision: 4, startDate: '2026-11-15', dueDate: '2026-11-20', title: 'From the session' });
    const activities = [updated(target, { dueDate: '2026-11-10' }, 2), updated(target, { title: 'Original' }, 4)];

    expect(plan({ tasks: [target], activities }).items).toMatchObject([{ effect: 'conflict', reason: 'dates_out_of_order' }]);
  });

  it('[core:undo-plan] a task deleted outside the core does not enter the plan or the count; without an activity, the plan is empty', () => {
    const gone = task();
    expect(plan({ tasks: [], activities: [created(gone)] })).toEqual({ alreadyUndone: 0, items: [] });
    expect(plan({})).toEqual({ alreadyUndone: 0, items: [] });
  });

  it('[core:undo-plan] a before of update_task outside the format throws an error (the persistence swaps it for PersistenceError)', () => {
    const target = task({ revision: 2 });
    expect(() => plan({ tasks: [target], activities: [updated(target, { title: 42 }, 2)] })).toThrow();
    expect(() => plan({ tasks: [target], activities: [{ ...updated(target, {}, 2), before: null }] })).toThrow();
  });
});

describe('[core:undo-composes-changes] the session\'s changes composed into one restore', () => {
  it('[core:undo-composes-changes] the same field changed several times goes back to the value from before the first change', () => {
    const current = task({ title: 'Third', priority: 'urgent' });

    expect(composeRestore(current, [{ title: 'First' }, { title: 'Second', priority: null }, { priority: 'high' }])).toEqual({
      before: { title: 'Third', priority: 'urgent' },
      after: { title: 'First', priority: null },
    });
  });

  it('[core:undo-composes-changes] different fields from different changes come back together, each to its previous value, and the untouched ones stay out', () => {
    const current = task({
      title: 'New',
      descriptionMd: 'New text',
      statusId: STATUS_DONE,
      taskType: 'bug',
      startDate: '2026-11-01',
      dueDate: '2026-11-30',
      assigneeActorId: ASSIGNEE,
      estimateMinutes: 90,
    });
    const updates = [
      { title: 'Old', statusId: STATUS_OPEN },
      { descriptionMd: '', taskType: 'task', estimateMinutes: null },
      { startDate: null, dueDate: '2026-11-20', assigneeActorId: null },
      { title: 'Intermediate', estimateMinutes: 30 },
    ];

    expect(composeRestore(current, updates)).toEqual({
      before: {
        title: 'New',
        descriptionMd: 'New text',
        statusId: STATUS_DONE,
        taskType: 'bug',
        startDate: '2026-11-01',
        dueDate: '2026-11-30',
        assigneeActorId: ASSIGNEE,
        estimateMinutes: 90,
      },
      after: {
        title: 'Old',
        descriptionMd: '',
        statusId: STATUS_OPEN,
        taskType: 'task',
        startDate: null,
        dueDate: '2026-11-20',
        assigneeActorId: null,
        estimateMinutes: null,
      },
    });
  });

  it('[core:undo-composes-changes] two session changes on the same task become a single compensation, with no conflict with the session itself', () => {
    const target = task({ revision: 3, title: 'Second', priority: 'high' });
    const first = updated(target, { title: 'Original' }, 2);
    const second = updated(target, { title: 'First', priority: null }, 3);

    const result = planSessionUndo({ activities: [first, second], tasks: [target], compensated: new Set(), children: [], statusIds: new Set(), deletedIds: new Set() });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      effect: 'restore',
      reason: 'changed_by_session',
      compensatedActivityId: second.id,
      restore: { before: { title: 'Second', priority: 'high' }, after: { title: 'Original', priority: null } },
    });
  });

  it('[core:undo-composes-changes] a change that goes back to the original value still becomes a field restore, with before and after equal', () => {
    const target = task({ revision: 3, title: 'Original' });
    expect(composeRestore(target, [{ title: 'Original' }, { title: 'Another' }])).toEqual({ before: { title: 'Original' }, after: { title: 'Original' } });
  });
});

describe('[core:status-undo-deleted-status] undo the session with the status from before deleted', () => {
  it('[core:status-undo-deleted-status] the task whose status from before was deleted stays (preserve), as when it changed later; with the status, it comes back', () => {
    const target = task({ revision: 2, statusId: STATUS_DONE });
    const closing = updated(target, { statusId: STATUS_OPEN }, 2);

    expect(plan({ activities: [closing], tasks: [target] }).items).toEqual([{ ref: target.ref, effect: 'preserve', reason: 'changed_after_session', compensated: closing.id }]);
    expect(plan({ activities: [closing], tasks: [target], statusIds: new Set([STATUS_OPEN]) }).items).toEqual([
      { ref: target.ref, effect: 'restore', reason: 'changed_by_session', compensated: closing.id },
    ]);
  });
});
