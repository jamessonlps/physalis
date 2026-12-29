import { describe, expect, it } from 'vitest';
import {
  DOMAIN_RESOURCES,
  ListPlansInput,
  ListPlansOutput,
  PLAN_KINDS,
  PLAN_STATES,
  PLAN_TASKS_MAX,
  PLAN_TTL_MINUTES,
  PlanDecisionResponse,
  PlanOperation,
  PlanOutcome,
  PlanOutput,
  ProposePlanInput,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const taskIds = (count: number) => Array.from({ length: count }, (_, index) => id(index + 1));
const LIST = id(900);
const STATUS_A = id(901);
const STATUS_B = id(902);
const NOW = '2026-11-19T12:00:00.000Z';
const LATER = '2026-11-19T12:15:00.000Z';

function issuesOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[]; code: string }[] } }) {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code }));
}

function plan(overrides: Record<string, unknown> = {}) {
  return {
    id: id(1000),
    title: 'Archive the old ones',
    kind: 'archive',
    session: { id: id(1001), name: 'Organize' },
    agentActorId: id(1002),
    createdAt: NOW,
    expiresAt: LATER,
    state: 'pending',
    hash: 'a'.repeat(64),
    operations: [{ kind: 'archive', taskId: id(1), expectedRevision: 3, subtaskCount: 0 }],
    labels: { tasks: { [id(1)]: { ref: 'TASK-1', title: 'One item' } }, lists: {}, statuses: {}, actors: {}, tags: {}, fields: {}, options: {} },
    decidedByActorId: null,
    decidedAt: null,
    outcome: null,
    ...overrides,
  };
}

describe('[contracts:plans] plan contracts', () => {
  it('[contracts:plans] the three kinds accept 1 to 100 tasks; 0 and 101 are refused in taskIds', () => {
    expect(PLAN_TASKS_MAX).toBe(100);
    expect(PLAN_TTL_MINUTES).toBe(15);
    expect(PLAN_KINDS).toEqual(['move', 'archive', 'bulk_update']);
    const variants = [
      { kind: 'archive' },
      { kind: 'move', toListId: LIST },
      { kind: 'bulk_update', changes: { priority: 'high' } },
    ];
    for (const variant of variants) {
      for (const count of [1, 100]) {
        expect(ProposePlanInput.safeParse({ ...variant, title: 'Plan', taskIds: taskIds(count) }).success).toBe(true);
      }
      for (const count of [0, 101]) {
        const codes = issuesOf(ProposePlanInput.safeParse({ ...variant, title: 'Plan', taskIds: taskIds(count) }));
        expect(codes.map((issue) => issue.path)).toEqual(['taskIds']);
      }
    }
    expect(issuesOf(ProposePlanInput.safeParse({ kind: 'rename', title: 'Plan', taskIds: taskIds(1) })).map((issue) => issue.path)).toEqual(['kind']);
  });

  it('[contracts:plans] an empty or space-only title is refused; the leading and trailing spaces come out; above 200 is refused', () => {
    const base = { kind: 'archive', taskIds: taskIds(1) };
    expect(issuesOf(ProposePlanInput.safeParse({ ...base, title: '' }))).toEqual([{ path: 'title', code: 'too_small' }]);
    expect(issuesOf(ProposePlanInput.safeParse({ ...base, title: '   ' }))).toEqual([{ path: 'title', code: 'too_small' }]);
    expect(issuesOf(ProposePlanInput.safeParse({ ...base, title: 'x'.repeat(201) }))).toEqual([{ path: 'title', code: 'too_big' }]);
    const parsed = ProposePlanInput.parse({ ...base, title: '  Archive  ' });
    expect(parsed.title).toBe('Archive');
  });

  it('[contracts:plans] foreign fields are refused: in the proposal, in the bulk changes and in the target of another kind', () => {
    expect(issuesOf(ProposePlanInput.safeParse({ kind: 'bulk_update', title: 'P', taskIds: taskIds(1), changes: { title: 'New' } }))).toEqual([
      { path: 'changes', code: 'unrecognized_keys' },
    ]);
    expect(issuesOf(ProposePlanInput.safeParse({ kind: 'archive', title: 'P', taskIds: taskIds(1), toListId: LIST }))).toEqual([{ path: '', code: 'unrecognized_keys' }]);
    expect(issuesOf(ProposePlanInput.safeParse({ kind: 'move', title: 'P', taskIds: taskIds(1) })).map((issue) => issue.path)).toEqual(['toListId']);
    expect(issuesOf(ProposePlanInput.safeParse({ kind: 'archive', title: 'P', taskIds: taskIds(1), expectedRevision: 2 }))).toEqual([
      { path: '', code: 'unrecognized_keys' },
    ]);
  });

  it('[contracts:plans] the operation is a union by kind, with the fields of each kind', () => {
    expect(PlanOperation.safeParse({ kind: 'archive', taskId: id(1), expectedRevision: 1, subtaskCount: 2 }).success).toBe(true);
    const move = { kind: 'move', taskId: id(1), expectedRevision: 1, subtaskCount: 0, fromListId: LIST, toListId: id(903), fromStatusId: STATUS_A, toStatusId: STATUS_B };
    expect(PlanOperation.safeParse(move).success).toBe(true);
    expect(issuesOf(PlanOperation.safeParse({ ...move, toStatusId: undefined })).map((issue) => issue.path)).toEqual(['toStatusId']);
    const update = {
      kind: 'update',
      taskId: id(1),
      expectedRevision: 2,
      changes: { priority: 'high', addTagIds: [id(50)], fields: [{ fieldId: id(60), value: 3 }] },
      before: { priority: null, tagIds: [], fields: { [id(60)]: null } },
    };
    expect(PlanOperation.safeParse(update).success).toBe(true);
    expect(issuesOf(PlanOperation.safeParse({ ...update, before: { title: 'x' } })).map((issue) => issue.path)).toEqual(['before']);
    expect(issuesOf(PlanOperation.safeParse({ kind: 'archive', taskId: id(1), expectedRevision: 0, subtaskCount: 0 })).map((issue) => issue.path)).toEqual([
      'expectedRevision',
    ]);
  });

  it('[contracts:plans] the outcome is a union by kind: applied, conflict (with at least one task) and failed', () => {
    expect(PlanOutcome.safeParse({ kind: 'applied', operations: 2, tasks: 3, spawnedRefs: ['TASK-9'] }).success).toBe(true);
    const gone = { taskId: id(1), expectedRevision: 2, currentRevision: null, archived: false, actorId: null, at: null };
    const changed = { taskId: id(2), expectedRevision: 2, currentRevision: 3, archived: true, actorId: id(70), at: NOW };
    expect(PlanOutcome.safeParse({ kind: 'conflict', tasks: [gone, changed] }).success).toBe(true);
    expect(issuesOf(PlanOutcome.safeParse({ kind: 'conflict', tasks: [] })).map((issue) => issue.path)).toEqual(['tasks']);
    expect(PlanOutcome.safeParse({ kind: 'failed', code: 'status_mapping' }).success).toBe(true);
    expect(issuesOf(PlanOutcome.safeParse({ kind: 'failed', code: '' })).map((issue) => issue.path)).toEqual(['code']);
    expect(PlanOutcome.safeParse({ kind: 'expired' }).success).toBe(false);
  });

  it('[contracts:plans] the read plan carries session, state, hash, labels and the outcome; the decision carries changed', () => {
    expect(PLAN_STATES).toEqual(['pending', 'applied', 'rejected', 'expired', 'conflict', 'failed']);
    expect(PlanOutput.safeParse(plan()).success).toBe(true);
    expect(issuesOf(PlanOutput.safeParse(plan({ hash: 'sha256:abc' }))).map((issue) => issue.path)).toEqual(['hash']);
    expect(issuesOf(PlanOutput.safeParse(plan({ operations: [] }))).map((issue) => issue.path)).toEqual(['operations']);
    const decided = plan({ state: 'applied', decidedByActorId: id(71), decidedAt: LATER, outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } });
    expect(PlanDecisionResponse.safeParse({ plan: decided, changed: true }).success).toBe(true);
    expect(PlanDecisionResponse.safeParse({ plan: decided }).success).toBe(false);
    expect(DOMAIN_RESOURCES).toContain('plan');
  });

  it('[contracts:plans] the list filters by state, caps from 1 to 50 (50 when not given) and counts the pending ones', () => {
    expect(ListPlansInput.parse({})).toEqual({ limit: 50 });
    expect(ListPlansInput.parse({ state: 'pending', limit: 1, cursor: 'abc' })).toEqual({ state: 'pending', limit: 1, cursor: 'abc' });
    expect(issuesOf(ListPlansInput.safeParse({ limit: 51 })).map((issue) => issue.path)).toEqual(['limit']);
    expect(issuesOf(ListPlansInput.safeParse({ limit: 0 })).map((issue) => issue.path)).toEqual(['limit']);
    expect(issuesOf(ListPlansInput.safeParse({ state: 'archived' })).map((issue) => issue.path)).toEqual(['state']);
    expect(ListPlansOutput.safeParse({ items: [plan()], nextCursor: null, pendingCount: 1 }).success).toBe(true);
    expect(issuesOf(ListPlansOutput.safeParse({ items: [], nextCursor: null })).map((issue) => issue.path)).toEqual(['pendingCount']);
    expect(issuesOf(ListPlansOutput.safeParse({ items: [], nextCursor: null, pendingCount: -1 })).map((issue) => issue.path)).toEqual(['pendingCount']);
  });
});
