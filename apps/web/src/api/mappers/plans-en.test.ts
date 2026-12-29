import { forceLocale } from '@physalis/i18n/testing';
import { HierarchyOutput, PlanOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { actorDirectory } = await import('./actors');
const { hierarchyIndex } = await import('./hierarchy');
const { toMutationPlan } = await import('./plans');
const { formatDate, formatEstimate, formatPreciseNumber } = await import('@physalis/ui');
type TaskContext = import('./tasks').TaskContext;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLAN_ID = id(1);
const SESSION = id(2);
const ME = id(30);
const ANA = id(31);
const CODEX = id(32);
const LIST_A = id(10);
const LIST_B = id(11);
const TODO = id(20);
const DOING = id(21);
const DONE_B = id(22);
const TASK_1 = id(101);
const TASK_2 = id(102);
const TASK_3 = id(103);
const TAG_A = id(40);
const TAG_B = id(41);
const TAG_C = id(42);
const FIELD_TEXT = id(50);
const FIELD_NUMBER = id(51);
const FIELD_DATE = id(52);
const FIELD_OPTION = id(53);
const OPTION = id(60);

const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;
const CONTEXT: TaskContext = { index: hierarchyIndex(HierarchyOutput.parse({ spaces: [] })), actors: actorDirectory(ACTORS, ME) };

const LABELS = {
  tasks: { [TASK_1]: { ref: 'TASK-1', title: 'Paint the living room' }, [TASK_2]: { ref: 'TASK-2', title: 'Replace the floor' } },
  lists: { [LIST_A]: 'Home › Renovation › Remodel', [LIST_B]: 'Home › Move' },
  statuses: { [TODO]: 'To do', [DOING]: 'Doing', [DONE_B]: 'To do' },
  actors: { [ANA]: 'Ana (in the proposal)' },
  tags: { [TAG_A]: 'Urgent', [TAG_B]: 'Home', [TAG_C]: 'External' },
  fields: { [FIELD_TEXT]: 'Note', [FIELD_NUMBER]: 'Cost', [FIELD_DATE]: 'Delivery', [FIELD_OPTION]: 'Supplier' },
  options: { [OPTION]: 'Local shop' },
};

function plan(overrides: Record<string, unknown> = {}): PlanOutput {
  return PlanOutput.parse({
    id: PLAN_ID,
    title: 'Tidy up the remodel',
    kind: 'archive',
    session: { id: SESSION, name: 'Organize the home' },
    agentActorId: CODEX,
    createdAt: '2026-11-19T15:00:00.000Z',
    expiresAt: '2026-11-19T15:15:00.000Z',
    state: 'pending',
    hash: 'a'.repeat(64),
    operations: [{ kind: 'archive', taskId: TASK_1, expectedRevision: 3, subtaskCount: 0 }],
    labels: LABELS,
    decidedByActorId: null,
    decidedAt: null,
    outcome: null,
    ...overrides,
  });
}

describe('[i18n:support-screens-en] the API plan as the interface shows it, in English', () => {
  it('[i18n:support-screens-en] a change shows one row per facet, in the screen order, with "empty" in place of null and the English labels', () => {
    const update = {
      kind: 'update',
      taskId: TASK_1,
      expectedRevision: 2,
      changes: {
        statusId: DOING,
        priority: 'urgent',
        taskType: 'bug',
        startDate: '2026-11-20',
        dueDate: null,
        assigneeActorId: ANA,
        estimateMinutes: 90,
        addTagIds: [TAG_C, TAG_B],
        removeTagIds: [TAG_A],
        fields: [
          { fieldId: FIELD_TEXT, value: 'Handle with care' },
          { fieldId: FIELD_NUMBER, value: 1500.5 },
          { fieldId: FIELD_DATE, value: '2026-12-01' },
          { fieldId: FIELD_OPTION, value: OPTION },
          { fieldId: id(59), value: null },
        ],
      },
      before: {
        statusId: TODO,
        priority: null,
        taskType: 'task',
        startDate: null,
        dueDate: '2026-11-30',
        assigneeActorId: CODEX,
        estimateMinutes: null,
        tagIds: [TAG_A, TAG_B],
        fields: { [FIELD_TEXT]: null, [FIELD_NUMBER]: 10, [FIELD_OPTION]: id(61) },
      },
    };
    const shown = toMutationPlan(plan({ kind: 'bulk_update', operations: [update] }), CONTEXT);
    const rows = shown.operations[0]?.changes ?? [];

    expect(shown.kind).toBe('bulk-update');
    expect(rows.map((row) => row.field)).toEqual([
      'Status',
      'Priority',
      'Type',
      'Start date',
      'Due date',
      'Assignee',
      'Estimate',
      'Tags',
      'Note',
      'Cost',
      'Delivery',
      'Supplier',
      id(59),
    ]);
    expect(rows[0]).toEqual({ field: 'Status', before: 'To do', after: 'Doing' });
    expect(rows[3]).toEqual({ field: 'Start date', before: 'empty', after: formatDate('2026-11-20') });
    expect(rows[4]).toEqual({ field: 'Due date', before: formatDate('2026-11-30'), after: 'empty' });
    expect(rows[5]).toEqual({ field: 'Assignee', before: 'Codex', after: 'Ana (in the proposal)' });
    expect(rows[6]).toEqual({ field: 'Estimate', before: 'empty', after: formatEstimate(90) });
    expect(rows[7]).toEqual({ field: 'Tags', before: 'Urgent, Home', after: 'Home, External' });
    expect(rows[8]).toEqual({ field: 'Note', before: 'empty', after: 'Handle with care' });
    expect(rows[9]).toEqual({ field: 'Cost', before: formatPreciseNumber(10), after: formatPreciseNumber(1500.5) });
    expect(rows[10]).toEqual({ field: 'Delivery', before: 'empty', after: formatDate('2026-12-01') });
    expect(rows[11]).toEqual({ field: 'Supplier', before: id(61), after: 'Local shop' });
    expect(rows[12]).toEqual({ field: id(59), before: 'empty', after: 'empty' });
  });

  it('[i18n:support-screens-en] a number field keeps its decimal places in the format of the language', () => {
    const update = { kind: 'update', taskId: TASK_2, expectedRevision: 1, changes: { fields: [{ fieldId: FIELD_NUMBER, value: 1500.125 }] }, before: { fields: { [FIELD_NUMBER]: 10 } } };
    const shown = toMutationPlan(plan({ kind: 'bulk_update', operations: [update] }), CONTEXT);
    expect(shown.operations[0]?.changes).toEqual([{ field: 'Cost', before: formatPreciseNumber(10), after: formatPreciseNumber(1500.125) }]);
  });

  it('[i18n:support-screens-en] a change of only part shows no tag row without tags before, and only the side that changed', () => {
    const update = (changes: Record<string, unknown>, before: Record<string, unknown>) => ({ kind: 'update', taskId: TASK_2, expectedRevision: 1, changes, before });
    const shown = toMutationPlan(
      plan({
        kind: 'bulk_update',
        operations: [
          update({ statusId: DOING, priority: null, fields: [{ fieldId: FIELD_TEXT, value: 'Hi' }] }, { priority: 'normal' }),
          { ...update({ addTagIds: [TAG_A] }, { tagIds: [] }), taskId: TASK_1 },
          { ...update({ removeTagIds: [TAG_B] }, { tagIds: [TAG_B] }), taskId: TASK_3 },
        ],
      }),
      CONTEXT,
    );

    const [first, second, third] = shown.operations;
    expect([first?.ref, first?.title]).toEqual(['TASK-2', 'Replace the floor']);
    expect(first?.changes.map((row) => row.field)).toEqual(['Status', 'Priority', 'Note']);
    expect(first?.changes[0]).toEqual({ field: 'Status', before: 'empty', after: 'Doing' });
    expect(first?.changes[1]?.after).toBe('empty');
    expect(first?.changes[2]).toEqual({ field: 'Note', before: 'empty', after: 'Hi' });
    expect(second).toMatchObject({ ref: 'TASK-1', title: 'Paint the living room', changes: [{ field: 'Tags', before: 'empty', after: 'Urgent' }] });
    expect(third).toMatchObject({ ref: TASK_3, title: '', changes: [{ field: 'Tags', before: 'Home', after: 'empty' }] });
  });

  it('[i18n:support-screens-en] a conflict gives one sentence per operation, who changed it and when, and the outcome with the refs', () => {
    const archive = (taskId: string) => ({ kind: 'archive', taskId, expectedRevision: 3, subtaskCount: 0 });
    const conflict = plan({
      state: 'conflict',
      operations: [archive(TASK_1), archive(TASK_2), archive(TASK_3)],
      decidedByActorId: ME,
      decidedAt: '2026-11-19T15:05:00.000Z',
      outcome: {
        kind: 'conflict',
        tasks: [
          { taskId: TASK_1, expectedRevision: 3, currentRevision: 5, archived: false, actorId: ANA, at: '2026-11-19T15:02:00.000Z' },
          { taskId: TASK_2, expectedRevision: 3, currentRevision: null, archived: false, actorId: null, at: null },
        ],
      },
    });
    const shown = toMutationPlan(conflict, CONTEXT);

    expect(shown.operations.map((operation) => operation.conflict)).toEqual([
      { actor: CONTEXT.actors.get(ANA), at: '2026-11-19T15:02:00.000Z', detail: 'the task went from revision 3 to 5.' },
      { actor: CONTEXT.actors.get(ME), at: '2026-11-19T15:05:00.000Z', detail: 'the task was archived or no longer exists.' },
      null,
    ]);
    expect(shown.outcome).toBe(
      'TASK-1 and TASK-2 changed after the plan was proposed. None of the 3 operations was applied. Ask the agent for a new plan, with the current revisions.',
    );

    const single = toMutationPlan(
      plan({ state: 'conflict', outcome: { kind: 'conflict', tasks: [{ taskId: TASK_3, expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null }] } }),
      CONTEXT,
    );
    expect(single.operations[0]?.conflict).toBeNull();
    expect(single.outcome).toBe(
      `${TASK_3} changed after the plan was proposed. None of the 1 operation was applied. Ask the agent for a new plan, with the current revisions.`,
    );
    const archivedConflict = toMutationPlan(
      plan({ state: 'conflict', outcome: { kind: 'conflict', tasks: [{ taskId: TASK_1, expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null }] } }),
      CONTEXT,
    );
    expect(archivedConflict.operations[0]?.conflict).toEqual({
      actor: CONTEXT.actors.get(CODEX),
      at: '2026-11-19T15:00:00.000Z',
      detail: 'the task was archived or no longer exists.',
    });
  });

  it('[i18n:support-screens-en] a move between statuses with the same name shows the list only', () => {
    const move = { kind: 'move', taskId: TASK_1, expectedRevision: 1, subtaskCount: 0, fromListId: LIST_A, toListId: LIST_B, fromStatusId: TODO, toStatusId: DONE_B };
    const shown = toMutationPlan(plan({ kind: 'move', operations: [move] }), CONTEXT);
    expect(shown.operations[0]?.changes).toEqual([{ field: 'List', before: 'Home › Renovation › Remodel', after: 'Home › Move' }]);
  });

  it('[i18n:support-screens-en] the outcome of an applied, a moved or a failed plan reads as one sentence', () => {
    const outcomeOf = (overrides: Record<string, unknown>) =>
      toMutationPlan(plan({ state: 'applied', decidedByActorId: ME, decidedAt: '2026-11-19T15:05:00.000Z', ...overrides }), CONTEXT).outcome;
    const moveOperation = { kind: 'move', taskId: TASK_1, expectedRevision: 1, subtaskCount: 0, fromListId: LIST_A, toListId: LIST_B, fromStatusId: TODO, toStatusId: DOING };
    const generic = "Couldn't apply the plan: something it uses changed or no longer exists. Nothing was changed. Ask the agent for a new plan.";

    expect(outcomeOf({ outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } })).toBe('1 operation applied on 1 task.');
    expect(outcomeOf({ outcome: { kind: 'applied', operations: 2, tasks: 3, spawnedRefs: ['TASK-9'] } })).toBe(
      '2 operations applied on 3 tasks. 1 next occurrence created.',
    );
    expect(outcomeOf({ outcome: { kind: 'applied', operations: 2, tasks: 2, spawnedRefs: ['TASK-9', 'TASK-10'] } })).toBe(
      '2 operations applied on 2 tasks. 2 next occurrences created.',
    );
    const destination =
      "Couldn't move the tasks: the destination has no status for all of them. Nothing was changed. Ask the agent for a new plan.";
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'status_outside_list' } })).toBe(destination);
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'status_mapping' } })).toBe(destination);
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'list_not_found' } })).toBe(generic);
    expect(outcomeOf({ state: 'failed', outcome: { kind: 'failed', code: 'status_outside_list' } })).toBe(generic);
    expect(outcomeOf({ state: 'rejected', outcome: null })).toBeNull();
  });
});
