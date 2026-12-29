import {
  conflict,
  forbidden,
  GetPlanToolOutput,
  ListId,
  notFound,
  missingScope,
  validation,
  type ErrorBody,
  type PlanOutput,
  type ProposePlanInput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  LIST_IN_FOLDER_ID,
  LIST_IN_SPACE_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  PLAN_ID,
  planOutput,
  planTaskId,
  planTaskTitle,
  TASK,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const SECRET_TITLE = 'secret-of-the-title-of-the-plan';
const SECRET_KEY = 'secret-of-the-key-of-the-plan';

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const failing = (error: DomainFailure) => () => Promise.reject(error);

const taskReader =
  (lists: Readonly<Record<string, string | null>> = {}, reads: string[] = []): Core['getTask'] =>
  (_ctx, taskId) => {
    reads.push(taskId);
    const listId = lists[taskId] === undefined ? LIST_IN_FOLDER_ID : lists[taskId];
    if (listId === null) return Promise.reject(new DomainFailure(notFound('task')));
    return Promise.resolve({ ...TASK, listId: ListId.parse(listId) });
  };

const planCore = (plan: PlanOutput, extra: Partial<Core> = {}): Partial<Core> => ({
  getPlan: () => Promise.resolve(plan),
  ...NO_SCOPE_READS,
  ...extra,
});

describe('[mcp:propose-plan] the propose_plan tool', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:propose-plan] passes the request, the key and the clock to the core and returns the McpPlan, replayed and the trace_id', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const proposed = planOutput({ kind: 'move', count: 2, toListId: LIST_IN_SPACE_ID });
    const { app } = createTestMcp({
      core: {
        proposePlan: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: proposed, replayed: true });
        },
      },
    });

    const result = await callTool(app, 'propose_plan', {
      kind: 'move',
      title: `  ${SECRET_TITLE}  `,
      taskIds: [planTaskId(1), planTaskId(2)],
      toListId: LIST_IN_SPACE_ID,
      idempotencyKey: SECRET_KEY,
    });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([
      [{ ...sessionless, traceId }, { kind: 'move', title: SECRET_TITLE, taskIds: [planTaskId(1), planTaskId(2)], toListId: LIST_IN_SPACE_ID }, SECRET_KEY, T0],
    ]);
    expect(result.structuredContent).toEqual({
      plan: {
        id: proposed.id,
        title: proposed.title,
        kind: 'move',
        state: 'pending',
        createdAt: proposed.createdAt,
        expiresAt: proposed.expiresAt,
        decidedAt: null,
        outcome: null,
        operationCount: 2,
        tasks: [
          { ref: 'TASK-1', title: planTaskTitle(1) },
          { ref: 'TASK-2', title: planTaskTitle(2) },
        ],
        tasksOmitted: 0,
      },
      replayed: true,
      trace_id: traceId,
    });
    const description = (await listTools(app)).find((tool) => tool.name === 'propose_plan')?.description ?? '';
    for (const fragment of ['nothing was applied, the person decides in "Approvals"', 'get_plan reads the outcome', 'returns the stored response']) {
      expect(description).toContain(fragment);
    }
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(Object.keys(result.structuredContent?.['plan'] ?? {})).not.toEqual(expect.arrayContaining(['labels']));
    expect(JSON.stringify(result.structuredContent)).not.toContain('decidedByActorId');
  });

  it('[mcp:propose-plan] each kind becomes the core request, and a field that is extra or missing is validation with the path, without calling the core', async () => {
    const calls: ProposePlanInput[] = [];
    const { app } = createTestMcp({
      core: {
        proposePlan: (_ctx, input) => {
          calls.push(input);
          return Promise.resolve({ response: planOutput(), replayed: false });
        },
      },
    });
    const base = { title: 'Plan', taskIds: [planTaskId(1)], idempotencyKey: 'types-1' };

    await callTool(app, 'propose_plan', { ...base, kind: 'archive' });
    await callTool(app, 'propose_plan', { ...base, kind: 'bulk_update', changes: { priority: 'high' } });
    expect(calls).toEqual([
      { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1)] },
      { kind: 'bulk_update', title: 'Plan', taskIds: [planTaskId(1)], changes: { priority: 'high' } },
    ]);

    const pathsOf = async (args: Record<string, unknown>) => {
      const body = errorOf(await callTool(app, 'propose_plan', args));
      expect(body.code).toBe('validation');
      return (body.details?.issues ?? []).map((issue) => issue.path.join('.'));
    };
    expect(await pathsOf({ ...base, kind: 'move' })).toEqual(['arguments.toListId']);
    expect(await pathsOf({ ...base, kind: 'archive', toListId: LIST_IN_SPACE_ID })).toEqual(['arguments.toListId']);
    expect(await pathsOf({ ...base, kind: 'archive', changes: { priority: 'high' } })).toEqual(['arguments.changes']);
    expect(await pathsOf({ ...base, kind: 'bulk_update' })).toEqual(['arguments.changes']);
    expect(await pathsOf({ ...base, kind: 'bulk_update', changes: { priority: 'high' }, toListId: LIST_IN_SPACE_ID })).toEqual(['arguments.toListId']);
    expect(await pathsOf({ ...base, kind: 'archive', taskIds: [] })).toEqual(['arguments.taskIds']);
    expect(await pathsOf({ kind: 'archive', taskIds: [planTaskId(1)] })).toEqual(expect.arrayContaining(['arguments.title', 'arguments.idempotencyKey']));
    expect(calls).toHaveLength(2);
  });

  it('[mcp:propose-plan] core errors become a structured error: forbidden, forbidden with the scope, not_found and validation with the plan code', async () => {
    const run = async (error: DomainFailure): Promise<ErrorBody> => {
      const { app } = createTestMcp({ core: { proposePlan: failing(error) } });
      return errorOf(await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1)], idempotencyKey: 'error-1' }));
    };

    expect(await run(new DomainFailure(forbidden()))).toMatchObject({ code: 'forbidden' });
    expect(await run(new DomainFailure(notFound('task')))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(await run(new DomainFailure(notFound('list')))).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    expect(await run(new DomainFailure(missingScope('tasks:write')))).toMatchObject({ code: 'forbidden', details: { scope: 'tasks:write' } });
    expect(await run(new DomainFailure(conflict('idempotency')))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    for (const code of ['duplicate_task', 'task_archived', 'same_list', 'status_mapping', 'tasks_in_different_lists', 'start_after_due', 'plan_no_effect']) {
      expect(await run(new DomainFailure(validation([{ path: ['taskIds', 1], code }])))).toMatchObject({
        code: 'validation',
        details: { issues: [{ path: ['taskIds', 1], code }] },
      });
    }
  });

  it('[mcp:propose-plan] a task outside the token root or that disappeared is the task not_found of the core, as it came, without MCP reading the tasks', async () => {
    const calls: unknown[] = [];
    const proposePlan: Core['proposePlan'] = (...args) => {
      calls.push(args);
      return Promise.reject(new DomainFailure(notFound('task')));
    };
    const taskIds = [planTaskId(1), planTaskId(2)];
    const { app } = createTestMcp({ core: { ...withAuth(), getTask: failing(new DomainFailure(forbidden())), proposePlan } });
    const result = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds, idempotencyKey: 'root-1' });
    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(errorOf(result).traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([[expect.objectContaining(sessionless), { kind: 'archive', title: 'Plan', taskIds }, 'root-1', T0]]);
  });

  it('[mcp:propose-plan] a whole-workspace token does not read the tasks beforehand: one in a "Local only" space gets the core forbidden refusal', async () => {
    const { app } = createTestMcp({
      core: {
        getTask: () => Promise.reject(new Error('should not read the task')),
        proposePlan: failing(new DomainFailure(forbidden())),
      },
    });

    const result = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1)], idempotencyKey: 'root-3' });

    expect(errorOf(result)).toMatchObject({ code: 'forbidden' });
  });

  it('[mcp:propose-plan] inside a list root, it proposes in a single core call, without reading the tasks or the lists of the root', async () => {
    const reads: string[] = [];
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        ...withAuth(),
        getTask: taskReader({}, reads),
        getHierarchy: failing(new DomainFailure(forbidden())),
        proposePlan: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: planOutput({ kind: 'archive', count: 2 }), replayed: false });
        },
      },
    });

    const result = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1), planTaskId(2)], idempotencyKey: 'root-2' });

    expect(result.isError).not.toBe(true);
    expect(reads).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('[mcp:propose-plan] the response fits in the size limit: the extra tasks become tasksOmitted (at least one stays)', async () => {
    const proposed = planOutput({ count: 40, padding: 400 });
    const { app } = createTestMcp({
      core: { proposePlan: () => Promise.resolve({ response: proposed, replayed: false }) },
      deps: { responseTokenLimit: 1500 },
    });

    const result = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1)], idempotencyKey: 'cut-0' });

    const plan = result.structuredContent?.['plan'];
    if (typeof plan !== 'object' || plan === null || !('tasks' in plan) || !Array.isArray(plan.tasks) || !('tasksOmitted' in plan)) throw new Error('plan missing');
    expect(plan.tasks.length).toBeGreaterThanOrEqual(1);
    expect(plan.tasks.length).toBeLessThan(40);
    expect(plan.tasksOmitted).toBe(40 - plan.tasks.length);
    expect(plan).toMatchObject({ operationCount: 40 });
    expect(plan.tasksOmitted).toBeGreaterThan(0);
  });

  it('[mcp:propose-plan] the versioned description cites the decision rules, is a write with a session, and the span carries the sha256 without title or key', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: { proposePlan: () => Promise.resolve({ response: planOutput(), replayed: false }) } });
    const tool = (await listTools(app)).find((entry) => entry.name === 'propose_plan');
    if (tool === undefined) throw new Error('propose_plan missing');
    for (const fragment of [
      'move',
      'archive',
      'bulk_update',
      'toListId',
      'changes',
      '1 to 100 tasks',
      'with no repetition',
      'You do not send a revision or a status',
      'default status of the same group',
      'nothing is applied until the person approves it in "Approvals"',
      '15 minutes',
      'only the person approves or rejects',
      'is not undone with the work period',
      'get_plan',
      'not_found',
      'forbidden',
      'no tasks:write permission',
      'duplicate_task',
      'task_archived',
      'same_list',
      'status_mapping',
      'tasks_in_different_lists',
      'start_after_due',
      'plan_no_effect',
      'permission of your connection',
      'idempotency',
    ]) {
      expect(tool.description).toContain(fragment);
    }
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['kind', 'title', 'taskIds', 'idempotencyKey']));
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(['changes', 'idempotencyKey', 'kind', 'taskIds', 'title', 'toListId']);

    await callTool(app, 'propose_plan', { kind: 'archive', title: SECRET_TITLE, taskIds: [planTaskId(1)], idempotencyKey: SECRET_KEY });

    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe('propose_plan');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool.description, 'utf8').digest('hex'));
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((entry) => entry.attributes))).not.toContain(SECRET_TITLE);
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((entry) => entry.attributes))).not.toContain(SECRET_KEY);
  });

  it('[mcp:propose-plan] the update_task description says moving and archiving only exist through propose_plan', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((entry) => entry.name === 'update_task');
    expect(tool?.description).toContain('moving and archiving tasks only exist through propose_plan');
    expect(tool?.description).toContain('reordering tasks does not exist');
  });
});

describe('[mcp:read-plan] the get_plan tool', () => {
  it('[mcp:read-plan] reads by id without a session, with the clock, and returns the McpPlan and the trace_id', async () => {
    const calls: unknown[] = [];
    const plan = planOutput({ kind: 'move', count: 2, toListId: LIST_IN_SPACE_ID });
    const { app } = createTestMcp({
      core: planCore(plan, {
        getPlan: (...args) => {
          calls.push(args);
          return Promise.resolve(plan);
        },
      }),
    });

    const result = await callTool(app, 'get_plan', { planId: PLAN_ID });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([[{ ...sessionless, traceId }, PLAN_ID, T0]]);
    expect(result.structuredContent).toEqual({
      plan: {
        id: PLAN_ID,
        title: plan.title,
        kind: 'move',
        state: 'pending',
        createdAt: plan.createdAt,
        expiresAt: plan.expiresAt,
        decidedAt: null,
        outcome: null,
        operationCount: 2,
        tasks: [
          { ref: 'TASK-1', title: planTaskTitle(1) },
          { ref: 'TASK-2', title: planTaskTitle(2) },
        ],
        tasksOmitted: 0,
      },
      trace_id: traceId,
    });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    const tool = (await listTools(app)).find((entry) => entry.name === 'get_plan');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.description).toContain('Read: always allowed');
  });

  it('[mcp:read-plan] without a planId or with one that is not an id it is validation, and the core is not even called', async () => {
    const { app } = createTestMcp({ core: planCore(planOutput(), { getPlan: failing(new DomainFailure(forbidden())) }) });
    for (const args of [{}, { planId: 'PLAN-1' }]) {
      const body = errorOf(await callTool(app, 'get_plan', args));
      expect(body.code).toBe('validation');
      expect((body.details?.issues ?? []).map((issue) => issue.path.join('.'))).toEqual(['arguments.planId']);
    }
  });

  it('[mcp:read-plan] a plan from someone else or nonexistent (core not_found) and a plan with a target outside the token root, that disappeared or in a local_only space give the same plan not_found', async () => {
    const missing = errorOf(await callTool(createTestMcp({ core: { getPlan: failing(new DomainFailure(notFound('plan'))) } }).app, 'get_plan', { planId: PLAN_ID }));
    expect(missing).toMatchObject({ code: 'not_found', details: { resource: 'plan' } });

    const refused = planCore(planOutput(), { getPlan: failing(new DomainFailure(notFound('plan'))) });
    const hidden: Partial<Core>[] = [
      { ...withAuth(), ...refused },
      { ...withAuth(), ...refused },
      { ...withAuth(), ...refused },
      refused,
    ];
    for (const core of hidden) {
      const { app } = createTestMcp({ core });
      const body = errorOf(await callTool(app, 'get_plan', { planId: PLAN_ID }));
      expect({ ...body, traceId: undefined }).toEqual({ ...missing, traceId: undefined });
    }
  });

  it('[mcp:read-plan] inside the places the plan shows up', async () => {
    const plan = planOutput({ kind: 'archive', count: 2 });
    const { app } = createTestMcp({ core: { ...withAuth(), ...planCore(plan) } });
    expect((await callTool(app, 'get_plan', { planId: PLAN_ID })).isError).toBeUndefined();
  });

  it('[mcp:read-plan] reads no plan task: one core call (getPlan), whatever the size of the plan, under a list root too', async () => {
    const plan = planOutput({ kind: 'move', count: 25, toListId: LIST_IN_SPACE_ID });
    let asked = 0;
    const { app } = createTestMcp({ core: { ...withAuth(), ...planCore(plan, { getPlan: () => ((asked += 1), Promise.resolve(plan)) }) } });

    const result = await callTool(app, 'get_plan', { planId: PLAN_ID });

    expect(result.isError).toBeUndefined();
    expect(asked).toBe(1);
    expect(result.structuredContent?.['plan']).toMatchObject({ operationCount: 25 });
  });

  it('[mcp:read-plan] the token limit cuts the tasks and adds the rest to tasksOmitted, with at least one', async () => {
    const plan = planOutput({ count: 50, padding: 400 });
    const { app } = createTestMcp({ core: planCore(plan), deps: { responseTokenLimit: 2000 } });

    const result = await callTool(app, 'get_plan', { planId: PLAN_ID });

    const body = result.structuredContent?.['plan'];
    if (typeof body !== 'object' || body === null || !('tasks' in body) || !Array.isArray(body.tasks) || !('tasksOmitted' in body)) throw new Error('plan missing');
    expect(body.tasks.length).toBeGreaterThanOrEqual(1);
    expect(body.tasks.length).toBeLessThan(50);
    expect(body.tasksOmitted).toBe(50 - body.tasks.length);
    expect(body).toMatchObject({ operationCount: 50 });
    expect(body.tasksOmitted).toBeGreaterThan(0);
    expect((await listTools(app)).find((tool) => tool.name === 'get_plan')?.description).toContain('tasksOmitted says how many were left out');

    const tiny = createTestMcp({ core: planCore(plan), deps: { responseTokenLimit: 1 } }).app;
    const tinyPlan = (await callTool(tiny, 'get_plan', { planId: PLAN_ID })).structuredContent?.['plan'];
    expect(tinyPlan).toMatchObject({ tasksOmitted: 49 });
  });

  it('[mcp:read-plan] the response of each outcome: applied, conflict, failure, rejected, expired and pending', async () => {
    const read = async (overrides: Record<string, unknown>) => {
      const { app } = createTestMcp({ core: planCore(planOutput({ count: 2 }, overrides)) });
      return GetPlanToolOutput.parse((await callTool(app, 'get_plan', { planId: PLAN_ID })).structuredContent).plan;
    };
    const decided = { decidedByActorId: AGENT_ACTOR_ID, decidedAt: '2026-11-08T12:05:00.000Z' };

    const applied = await read({
      ...decided,
      state: 'applied',
      outcome: { kind: 'applied', operations: 2, tasks: 3, spawnedRefs: ['TASK-9'] },
    });
    expect(applied).toMatchObject({ state: 'applied', decidedAt: '2026-11-08T12:05:00.000Z', outcome: { kind: 'applied', operations: 2, tasks: 3, spawnedRefs: ['TASK-9'] } });

    const conflicted = await read({
      ...decided,
      state: 'conflict',
      outcome: {
        kind: 'conflict',
        tasks: [
          { taskId: planTaskId(2), expectedRevision: 3, currentRevision: 5, archived: false, actorId: null, at: null },
          { taskId: planTaskId(1), expectedRevision: 3, currentRevision: null, archived: false, actorId: null, at: null },
        ],
      },
    });
    expect(conflicted).toMatchObject({
      state: 'conflict',
      outcome: {
        kind: 'conflict',
        tasks: [
          { taskId: planTaskId(2), ref: 'TASK-2', expectedRevision: 3, currentRevision: 5, archived: false },
          { taskId: planTaskId(1), ref: 'TASK-1', expectedRevision: 3, currentRevision: null, archived: false },
        ],
      },
    });

    const failed = await read({ ...decided, state: 'failed', outcome: { kind: 'failed', code: 'status_mapping' } });
    expect(failed).toMatchObject({ state: 'failed', outcome: { kind: 'failed', code: 'status_mapping' } });

    expect(await read({ ...decided, state: 'rejected' })).toMatchObject({ state: 'rejected', outcome: null });
    expect(await read({ state: 'expired' })).toMatchObject({ state: 'expired', outcome: null, decidedAt: null });
    expect(await read({})).toMatchObject({ state: 'pending', outcome: null, decidedAt: null });
    const description = (await listTools(createTestMcp().app)).find((tool) => tool.name === 'get_plan')?.description ?? '';
    for (const fragment of ['currentRevision null: the task no longer exists', 'nothing was applied, so read the tasks and propose a new plan', 'Failed: the error code, and nothing was applied', 'Rejected and expired: nothing was changed', 'Pending: the person has not decided yet in "Approvals"']) {
      expect(description).toContain(fragment);
    }
  });

  it('[mcp:read-plan] one task and one operation stay singular, the archived one is stated, and with no label in the snapshot the task list is empty and the conflict ref is null, with the id', async () => {
    const read = async (plan: PlanOutput) => GetPlanToolOutput.parse((await callTool(createTestMcp({ core: planCore(plan) }).app, 'get_plan', { planId: PLAN_ID })).structuredContent).plan;
    const decided = { decidedByActorId: AGENT_ACTOR_ID, decidedAt: '2026-11-08T12:05:00.000Z' };

    const single = await read(planOutput({ count: 1 }, { ...decided, state: 'applied', outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } }));
    expect(single).toMatchObject({ operationCount: 1, tasks: [{ ref: 'TASK-1' }], outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } });

    const noLabels = planOutput(
      { count: 1 },
      {
        ...decided,
        state: 'conflict',
        labels: { tasks: {}, lists: {}, statuses: {}, actors: {}, tags: {}, fields: {}, options: {} },
        outcome: { kind: 'conflict', tasks: [{ taskId: planTaskId(1), expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null }] },
      },
    );
    const conflicted = await read(noLabels);
    expect(conflicted.tasks).toEqual([]);
    expect(conflicted.outcome).toEqual({ kind: 'conflict', tasks: [{ taskId: planTaskId(1), expectedRevision: 3, currentRevision: 4, archived: true, actorId: null, at: null, ref: null }] });
  });

  it('[mcp:read-plan] a non-domain failure while reading the plan comes out as an unexpected error, never as a plan that does not exist', async () => {
    const { app, logs } = createTestMcp({ core: planCore(planOutput(), { getPlan: () => Promise.reject(new Error('database down')) }) });
    const body = errorOf(await callTool(app, 'get_plan', { planId: PLAN_ID }));
    expect(body.code).toBe('internal');
    expect(JSON.stringify(body)).not.toContain('database down');
    expect(logs.text()).not.toContain('database down');
  });

  it('[mcp:read-plan] a domain failure of the core that is not not_found (forbidden: a token that is not this agent\'s) is propagated as its own error, without treating the plan as invisible', async () => {
    const reads: string[] = [];
    const { app } = createTestMcp({
      core: planCore(planOutput(), {
        getPlan: (_ctx, planId) => {
          reads.push(planId);
          return Promise.reject(new DomainFailure(forbidden()));
        },
      }),
    });
    const body = errorOf(await callTool(app, 'get_plan', { planId: PLAN_ID }));
    expect(body.code).toBe('forbidden');
    expect(body.code).not.toBe('not_found');
    expect(reads).toEqual([PLAN_ID]);
  });

  it('[mcp:read-plan] title, refs and key do not go to the span; only the response carries them', async () => {
    const tracing = installTracing();
    try {
      const plan = planOutput({}, { title: SECRET_TITLE });
      const { app, logs } = createTestMcp({ core: planCore(plan) });
      const result = await callTool(app, 'get_plan', { planId: PLAN_ID });
      expect(z.tuple([z.object({ type: z.literal('text'), text: z.string() })]).parse(result.content)[0].text).toContain(SECRET_TITLE);
      const spans = JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes));
      expect(spans).not.toContain(SECRET_TITLE);
      expect(spans).not.toContain('TASK-1');
      expect(logs.text()).not.toContain(SECRET_TITLE);
    } finally {
      await tracing.dispose();
    }
  });
});

describe('[mcp:facts-from-text-as-fields] get_plan in conflict', () => {
  it('[mcp:facts-from-text-as-fields] each task of the conflict carries the ref of the snapshot (null when the snapshot lacks it), in both channels', async () => {
    const base = planOutput({ count: 2 });
    const plan = planOutput({ count: 2 }, {
      decidedByActorId: AGENT_ACTOR_ID,
      decidedAt: '2026-11-08T12:05:00.000Z',
      state: 'conflict',
      labels: { ...base.labels, tasks: { [planTaskId(2)]: { ref: 'TASK-2', title: planTaskTitle(2) } } },
      outcome: {
        kind: 'conflict',
        tasks: [
          { taskId: planTaskId(2), expectedRevision: 3, currentRevision: 5, archived: false, actorId: null, at: null },
          { taskId: planTaskId(1), expectedRevision: 3, currentRevision: null, archived: true, actorId: null, at: null },
        ],
      },
    });
    const result = await callTool(createTestMcp({ core: planCore(plan) }).app, 'get_plan', { planId: PLAN_ID });

    const { outcome } = GetPlanToolOutput.parse(result.structuredContent).plan;
    expect(outcome).toEqual({
      kind: 'conflict',
      tasks: [
        { taskId: planTaskId(2), expectedRevision: 3, currentRevision: 5, archived: false, actorId: null, at: null, ref: 'TASK-2' },
        { taskId: planTaskId(1), expectedRevision: 3, currentRevision: null, archived: true, actorId: null, at: null, ref: null },
      ],
    });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    expect(JSON.stringify(result.structuredContent)).toContain('"ref":"TASK-2"');
  });
});

describe('[mcp:plan-no-approve] the agent only proposes and reads', () => {
  it('[mcp:plan-no-approve] no tool touches approve, reject, list plans nor the move, archive and bulk entry points', async () => {
    const touched: string[] = [];
    const forbiddenMembers = ['approvePlan', 'rejectPlan', 'listPlans', 'moveTasks', 'archiveTasks', 'restoreTasks', 'bulkUpdateTasks', 'setTaskParent'];
    const { core } = createTestMcp({ core: { ...planCore(planOutput()), proposePlan: () => Promise.resolve({ response: planOutput(), replayed: false }) } }).deps;
    const watched = new Proxy(core, {
      get(target, property, receiver) {
        if (typeof property === 'string' && forbiddenMembers.includes(property)) touched.push(property);
        const member: unknown = Reflect.get(target, property, receiver);
        return member;
      },
    });
    const { app } = createTestMcp({ deps: { core: watched } });

    for (const tool of await listTools(app)) await callTool(app, tool.name, {});
    await callTool(app, 'propose_plan', { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1)], idempotencyKey: 'no-1' });
    await callTool(app, 'get_plan', { planId: PLAN_ID });

    expect(touched).toEqual([]);
  });

  it('[mcp:plan-no-approve] the tool list has no move, archive, bulk, approve, reject nor list plans', async () => {
    const { app } = createTestMcp();
    const names = (await listTools(app)).map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['propose_plan', 'get_plan']));
    const allowed = [
      'set_task_parent',
      'remove_reminder',
      'rename_space',
      'rename_folder',
      'rename_list',
      'rename_doc',
      'archive_doc',
      'delete_doc',
      'restore_doc',
      'restore_doc_from_trash',
      'move_folder',
      'move_list',
      'move_doc',
      'reorder_space',
    ];
    for (const name of names.filter((candidate) => !allowed.includes(candidate))) expect(name).not.toMatch(/move|delete|rename|reorder|archive|restore|bulk|parent|approve|reject|list_plans|decide/);
  });
});
