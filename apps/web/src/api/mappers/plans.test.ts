import { it, expect, describe } from 'vitest';
import { PlanOutput, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toMutationPlan } from './plans';
import type { TaskContext } from './tasks';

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
  lists: { [LIST_A]: 'Home › Construction › Renovation', [LIST_B]: 'Home › Moving' },
  statuses: { [TODO]: 'To do', [DOING]: 'Doing', [DONE_B]: 'To do' },
  actors: { [ANA]: 'Ana (in the proposal)' },
  tags: { [TAG_A]: 'Urgent', [TAG_B]: 'Home', [TAG_C]: 'External' },
  fields: { [FIELD_TEXT]: 'Note', [FIELD_NUMBER]: 'Cost', [FIELD_DATE]: 'Delivery', [FIELD_OPTION]: 'Supplier' },
  options: { [OPTION]: 'Neighborhood store' },
};

function plan(overrides: Record<string, unknown> = {}): PlanOutput {
  return PlanOutput.parse({
    id: PLAN_ID,
    title: 'Tidy up the renovation',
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

describe('[web-api:plan-texts] the API plan as the interface shows it', () => {
  it('[web-api:plan-texts] archive: no rows, the snapshot names, the session, the agent and the pending one without an outcome', () => {
    const shown = toMutationPlan(plan(), CONTEXT);

    expect(shown).toEqual({
      id: PLAN_ID,
      title: 'Tidy up the renovation',
      kind: 'archive',
      session: 'Organize the home',
      agent: CONTEXT.actors.get(CODEX),
      createdAt: '2026-11-19T15:00:00.000Z',
      expiresAt: '2026-11-19T15:15:00.000Z',
      state: 'pending',
      operations: [{ id: TASK_1, kind: 'archive', ref: 'TASK-1', title: 'Paint the living room', expectedRevision: 3, changes: [], conflict: null }],
      hash: 'a'.repeat(64),
      decidedBy: null,
      decidedAt: null,
      outcome: null,
    });
  });

  it('[web-api:plan-texts] move: the list with the snapshot path (even after renamed) and the status only when the name changes', () => {
    const move = (taskId: string, toStatusId: string) => ({ kind: 'move', taskId, expectedRevision: 1, subtaskCount: 0, fromListId: LIST_A, toListId: LIST_B, fromStatusId: TODO, toStatusId });
    const shown = toMutationPlan(plan({ kind: 'move', operations: [move(TASK_1, DOING), move(TASK_2, DONE_B)] }), CONTEXT);

    expect(shown.kind).toBe('move');
    expect(shown.operations.map((operation) => [operation.kind, operation.changes])).toEqual([
      [
        'move',
        [
          { field: 'List', before: 'Home › Construction › Renovation', after: 'Home › Moving' },
          { field: 'Status', before: 'To do', after: 'Doing' },
        ],
      ],
      ['move', [{ field: 'List', before: 'Home › Construction › Renovation', after: 'Home › Moving' }]],
    ]);
  });

  it('[web-api:plan-texts] change: one row per facet, in the screen order, with "empty" in place of null and the interface labels', () => {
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
          { fieldId: FIELD_TEXT, value: 'With care' },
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

    expect(shown.kind).toBe('bulk-update');
    expect(shown.operations[0]?.kind).toBe('update');
    expect(shown.operations[0]?.changes).toEqual([
      { field: 'Status', before: 'To do', after: 'Doing' },
      { field: 'Priority', before: 'empty', after: 'Urgent' },
      { field: 'Type', before: 'Task', after: 'Bug' },
      { field: 'Start date', before: 'empty', after: 'Nov 20, 2026' },
      { field: 'Due date', before: 'Nov 30, 2026', after: 'empty' },
      { field: 'Assignee', before: 'Codex', after: 'Ana (in the proposal)' },
      { field: 'Estimate', before: 'empty', after: '1 h 30 min' },
      { field: 'Tags', before: 'Urgent, Home', after: 'Home, External' },
      { field: 'Note', before: 'empty', after: 'With care' },
      { field: 'Cost', before: '10', after: '1,500.5' },
      { field: 'Delivery', before: 'empty', after: 'Dec 1, 2026' },
      { field: 'Supplier', before: id(61), after: 'Neighborhood store' },
      { field: id(59), before: 'empty', after: 'empty' },
    ]);
  });

  it('[i18n:format-pt-br] a number field is written in the format of the language, with its decimal places', () => {
    const update = { kind: 'update', taskId: TASK_2, expectedRevision: 1, changes: { fields: [{ fieldId: FIELD_NUMBER, value: 1500.125 }] }, before: { fields: { [FIELD_NUMBER]: 10 } } };
    const shown = toMutationPlan(plan({ kind: 'bulk_update', operations: [update] }), CONTEXT);
    expect(shown.operations[0]?.changes).toEqual([{ field: 'Cost', before: '10', after: '1,500.125' }]);
  });

  it('[web-api:plan-texts] change only part: without tags before there is no tag row; only adding or only removing; the status without a value before', () => {
    const update = (changes: Record<string, unknown>, before: Record<string, unknown>) => ({ kind: 'update', taskId: TASK_2, expectedRevision: 1, changes, before });
    const shown = toMutationPlan(
      plan({
        kind: 'bulk_update',
        operations: [
          update({ statusId: DOING, priority: null, fields: [{ fieldId: FIELD_TEXT, value: 'Oi' }] }, { priority: 'normal' }),
          { ...update({ addTagIds: [TAG_A] }, { tagIds: [] }), taskId: TASK_1 },
          { ...update({ removeTagIds: [TAG_B] }, { tagIds: [TAG_B] }), taskId: TASK_3 },
        ],
      }),
      CONTEXT,
    );

    expect(shown.operations.map((operation) => [operation.ref, operation.title, operation.changes])).toEqual([
      ['TASK-2', 'Replace the floor', [{ field: 'Status', before: 'empty', after: 'Doing' }, { field: 'Priority', before: 'Normal', after: 'empty' }, { field: 'Note', before: 'empty', after: 'Oi' }]],
      ['TASK-1', 'Paint the living room', [{ field: 'Tags', before: 'empty', after: 'Urgent' }]],
      [TASK_3, '', [{ field: 'Tags', before: 'Home', after: 'empty' }]],
    ]);
  });

  it('[web-api:plan-texts] conflict: the sentence per operation, who changed it and when, and the outcome with the refs', () => {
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
    expect(shown.decidedBy).toEqual(CONTEXT.actors.get(ME));
    expect([shown.agent.name, CONTEXT.actors.get(ANA).name]).toEqual(['Codex', 'Ana']);
    expect(shown.outcome).toBe('TASK-1 and TASK-2 changed after the plan was proposed. None of the 3 operations was applied. Ask the agent for a new plan, with the current revisions.');

    const single = toMutationPlan(
      plan({ state: 'conflict', outcome: { kind: 'conflict', tasks: [{ taskId: TASK_3, expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null }] } }),
      CONTEXT,
    );
    expect(single.operations[0]?.conflict).toBeNull();
    expect(single.outcome).toBe(`${TASK_3} changed after the plan was proposed. None of the 1 operation was applied. Ask the agent for a new plan, with the current revisions.`);
    const archivedConflict = toMutationPlan(
      plan({ state: 'conflict', outcome: { kind: 'conflict', tasks: [{ taskId: TASK_1, expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null }] } }),
      CONTEXT,
    );
    expect(archivedConflict.operations[0]?.conflict).toEqual({ actor: CONTEXT.actors.get(CODEX), at: '2026-11-19T15:00:00.000Z', detail: 'the task was archived or no longer exists.' });
  });

  it('[web-api:plan-texts] applied, with and without occurrences, and the failures: the target status when moving and the rest', () => {
    const outcomeOf = (overrides: Record<string, unknown>) => toMutationPlan(plan({ state: 'applied', decidedByActorId: ME, decidedAt: '2026-11-19T15:05:00.000Z', ...overrides }), CONTEXT).outcome;
    const moveOperation = { kind: 'move', taskId: TASK_1, expectedRevision: 1, subtaskCount: 0, fromListId: LIST_A, toListId: LIST_B, fromStatusId: TODO, toStatusId: DOING };

    expect(outcomeOf({ outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } })).toBe('1 operation applied on 1 task.');
    expect(outcomeOf({ outcome: { kind: 'applied', operations: 2, tasks: 3, spawnedRefs: ['TASK-9'] } })).toBe('2 operations applied on 3 tasks. 1 next occurrence created.');
    expect(outcomeOf({ outcome: { kind: 'applied', operations: 2, tasks: 2, spawnedRefs: ['TASK-9', 'TASK-10'] } })).toBe('2 operations applied on 2 tasks. 2 next occurrences created.');
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'status_outside_list' } })).toBe(
      "Couldn't move the tasks: the destination has no status for all of them. Nothing was changed. Ask the agent for a new plan.",
    );
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'status_mapping' } })).toBe(
      "Couldn't move the tasks: the destination has no status for all of them. Nothing was changed. Ask the agent for a new plan.",
    );
    const generic = "Couldn't apply the plan: something it uses changed or no longer exists. Nothing was changed. Ask the agent for a new plan.";
    expect(outcomeOf({ kind: 'move', operations: [moveOperation], state: 'failed', outcome: { kind: 'failed', code: 'list_not_found' } })).toBe(generic);
    expect(outcomeOf({ state: 'failed', outcome: { kind: 'failed', code: 'status_outside_list' } })).toBe(generic);
    expect(outcomeOf({ state: 'rejected', outcome: null })).toBeNull();
  });
});
