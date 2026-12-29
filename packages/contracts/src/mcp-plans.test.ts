import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  GetPlanToolInput,
  GetPlanToolOutput,
  MCP_TOOL_NAMES,
  McpPlan,
  PLAN_TASKS_MAX,
  ProposePlanToolInput,
  ProposePlanToolOutput,
} from './index.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const taskIds = (count: number) => Array.from({ length: count }, (_, index) => id(index + 1));
const LIST = id(900);
const TRACE_ID = 'a'.repeat(32);
const KEY = 'plan-1';

function pathsOf(result: { success: boolean; error?: { issues: readonly { path: PropertyKey[] }[] } }): string[] {
  expect(result.success).toBe(false);
  return (result.error?.issues ?? []).map((issue) => issue.path.map(String).join('.'));
}

const plan = (overrides: Record<string, unknown> = {}) => ({
  id: id(1000),
  title: 'Move the old ones',
  kind: 'move',
  state: 'pending',
  createdAt: '2026-11-19T12:00:00.000Z',
  expiresAt: '2026-11-19T12:15:00.000Z',
  decidedAt: null,
  outcome: null,
  operationCount: 2,
  tasks: [
    { ref: 'TASK-1', title: 'One item' },
    { ref: 'TASK-2', title: 'Other' },
  ],
  tasksOmitted: 0,
  ...overrides,
});

describe('[contracts:mcp-plans] propose_plan and get_plan tools', () => {
  it('[contracts:mcp-plans] the two tools come right after get_context, in that order (the import ones came after them)', () => {
    const after = MCP_TOOL_NAMES.indexOf('get_context') + 1;
    expect(after).toBe(12);
    expect(MCP_TOOL_NAMES.slice(after, after + 2)).toEqual(['propose_plan', 'get_plan']);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(MCP_TOOL_NAMES.length);
  });

  it('[contracts:mcp-plans] the input schema is a plain object, with no union at the root, with a description on every field', () => {
    const json = z.toJSONSchema(ProposePlanToolInput, { io: 'input' });
    expect(json.type).toBe('object');
    expect(json.anyOf).toBeUndefined();
    expect(json.oneOf).toBeUndefined();
    expect(Object.keys(json.properties ?? {}).sort()).toEqual(['changes', 'idempotencyKey', 'kind', 'taskIds', 'title', 'toListId']);
    expect([...(json.required ?? [])].sort()).toEqual(['idempotencyKey', 'kind', 'taskIds', 'title']);
    for (const property of Object.values(json.properties ?? {})) {
      expect(typeof (z.object({ description: z.string().min(1) }).parse(property)).description).toBe('string');
    }
  });

  it('[contracts:mcp-plans] each kind becomes the core request, with the key kept apart', () => {
    expect(ProposePlanToolInput.parse({ kind: 'archive', title: '  Archive  ', taskIds: taskIds(2), idempotencyKey: KEY })).toEqual({
      plan: { kind: 'archive', title: 'Archive', taskIds: taskIds(2) },
      idempotencyKey: KEY,
    });
    expect(ProposePlanToolInput.parse({ kind: 'move', title: 'Move', taskIds: taskIds(1), toListId: LIST, idempotencyKey: KEY })).toEqual({
      plan: { kind: 'move', title: 'Move', taskIds: taskIds(1), toListId: LIST },
      idempotencyKey: KEY,
    });
    expect(ProposePlanToolInput.parse({ kind: 'bulk_update', title: 'Batch', taskIds: taskIds(1), changes: { priority: 'high' }, idempotencyKey: KEY })).toEqual({
      plan: { kind: 'bulk_update', title: 'Batch', taskIds: taskIds(1), changes: { priority: 'high' } },
      idempotencyKey: KEY,
    });
  });

  it('[contracts:mcp-plans] a field that is left over or missing for the kind is a validation error with the field path', () => {
    const base = { title: 'Plan', taskIds: taskIds(1), idempotencyKey: KEY };
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'move' }))).toEqual(['toListId']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'move', toListId: LIST, changes: { priority: 'high' } }))).toEqual(['changes']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'bulk_update' }))).toEqual(['changes']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'bulk_update', changes: { priority: 'high' }, toListId: LIST }))).toEqual(['toListId']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'archive', toListId: LIST }))).toEqual(['toListId']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'archive', changes: { priority: 'high' } }))).toEqual(['changes']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, kind: 'rename' }))).toEqual(['kind']);
  });

  it('[contracts:mcp-plans] taskIds goes from 1 to 100, title and key are required; a repeated task passes the schema (the refusal belongs to the core)', () => {
    const base = { kind: 'archive', title: 'Plan', idempotencyKey: KEY };
    for (const count of [1, PLAN_TASKS_MAX]) expect(ProposePlanToolInput.safeParse({ ...base, taskIds: taskIds(count) }).success).toBe(true);
    for (const count of [0, PLAN_TASKS_MAX + 1]) expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, taskIds: taskIds(count) }))).toEqual(['taskIds']);
    expect(pathsOf(ProposePlanToolInput.safeParse({ kind: 'archive', taskIds: taskIds(1) }))).toEqual(expect.arrayContaining(['title', 'idempotencyKey']));
    expect(pathsOf(ProposePlanToolInput.safeParse({ ...base, taskIds: ['TASK-0'] }))).toEqual(['taskIds.0']);
    const repeated = ProposePlanToolInput.safeParse({ ...base, taskIds: [id(1), id(1)] });
    expect(repeated.success).toBe(true);
  });

  it('[contracts:mcp-plans] get_plan asks only for the plan id', () => {
    expect(GetPlanToolInput.parse({ planId: id(1000) })).toEqual({ planId: id(1000) });
    for (const invalid of [{}, { planId: 'PLAN-1' }]) expect(GetPlanToolInput.safeParse(invalid).success).toBe(false);
    expect(GetPlanToolInput.parse({ planId: id(1000), workspaceId: id(1) })).toEqual({ planId: id(1000) });
  });

  it('[contracts:mcp-plans] McpPlan carries no labels, operations or who decided, and brings the outcome and what was cut', () => {
    expect(McpPlan.parse(plan())).toEqual(plan());
    const applied = plan({ state: 'applied', decidedAt: '2026-11-19T12:05:00.000Z', outcome: { kind: 'applied', operations: 2, tasks: 2, spawnedRefs: ['TASK-9'] } });
    expect(McpPlan.parse(applied)).toEqual(applied);
    const parsed = McpPlan.parse({ ...plan(), labels: {}, operations: [], decidedByActorId: id(5) });
    expect(Object.keys(parsed)).not.toEqual(expect.arrayContaining(['labels', 'operations', 'decidedByActorId']));
    expect(McpPlan.parse(plan({ tasks: [{ ref: 'TASK-1', title: 'One item' }], tasksOmitted: 1 })).tasksOmitted).toBe(1);
    for (const invalid of [{ operationCount: 0 }, { state: 'done' }, { tasks: [{ ref: 'TASK-0', title: 'x' }] }, { tasksOmitted: -1 }, { decidedAt: 'yesterday' }]) {
      expect(McpPlan.safeParse(plan(invalid)).success).toBe(false);
    }
  });

  it('[contracts:mcp-plans] the outputs carry the trace_id, and the propose_plan one also carries replayed', () => {
    const proposed = { plan: plan(), replayed: false, trace_id: TRACE_ID };
    expect(ProposePlanToolOutput.parse(proposed)).toEqual(proposed);
    expect(ProposePlanToolOutput.safeParse({ plan: plan(), trace_id: TRACE_ID }).success).toBe(false);
    expect(ProposePlanToolOutput.safeParse({ ...proposed, trace_id: 'x' }).success).toBe(false);
    const read = { plan: plan(), trace_id: TRACE_ID };
    expect(GetPlanToolOutput.parse(read)).toEqual(read);
    expect(GetPlanToolOutput.safeParse({ plan: plan() }).success).toBe(false);
  });
});
