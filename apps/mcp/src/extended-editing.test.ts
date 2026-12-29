import { AgentUpdateChecklistResponse, conflict, forbidden, notFound, missingScope, TaskOutput, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  resolvingRefs,
  TASK,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const PARENT_ID = '019a0000-0000-7000-8000-000000002002';
const TAG_ID = '019a0000-0000-7000-8000-000000009001';
const FIELD_ID = '019a0000-0000-7000-8000-000000009002';
const CHECKLIST_ID = '019a0000-0000-7000-8000-000000009003';
const ITEM_ID = '019a0000-0000-7000-8000-000000009004';
const SECRET = 'secret-of-the-text';

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const PARENT_TASK_ID = TASK.id.replace(/1$/, '2');
const taskTwo = (overrides: Record<string, unknown> = {}) => TaskOutput.parse({ ...TASK, id: PARENT_TASK_ID, ref: 'TASK-2', ...overrides });

const reading: Partial<Core> = { resolveTaskRefs: resolvingRefs([TASK, taskTwo()]) };

const refuse = (error: DomainFailure) => () => Promise.reject(error);

const TOOLS = {
  set_task_tags: {
    method: 'agentSetTaskTags',
    args: { ref: 'TASK-1', expectedRevision: 3, add: [`  ${SECRET} `], idempotencyKey: 'e-1' },
    sent: { expectedRevision: 3, add: [SECRET] },
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, tags: [{ id: TAG_ID, name: SECRET, color: 'gray' }] },
  },
  set_task_fields: {
    method: 'agentSetTaskFields',
    args: { ref: 'TASK-1', expectedRevision: 3, values: [{ fieldId: FIELD_ID, value: SECRET }], idempotencyKey: 'e-2' },
    sent: { expectedRevision: 3, values: [{ fieldId: FIELD_ID, value: SECRET }] },
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, fields: { [FIELD_ID]: SECRET } },
  },
  update_checklist: {
    method: 'agentUpdateChecklist',
    args: { ref: 'TASK-1', expectedRevision: 3, ops: [{ op: 'add_item', checklistId: CHECKLIST_ID, text: SECRET }], idempotencyKey: 'e-3' },
    sent: { expectedRevision: 3, ops: [{ op: 'add_item', checklistId: CHECKLIST_ID, text: SECRET }] },
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, results: [{ op: 'add_item', checklistId: CHECKLIST_ID, itemId: ITEM_ID, changed: true }] },
  },
  set_task_parent: {
    method: 'agentSetTaskParent',
    args: { ref: 'TASK-1', expectedRevision: 3, parentRef: 'TASK-2', idempotencyKey: 'e-4' },
    sent: { expectedRevision: 3, parentTaskId: PARENT_TASK_ID },
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, parentTaskId: PARENT_ID, parentRef: 'TASK-2' },
  },
} as const;

type ToolName = keyof typeof TOOLS;
const NAMES = ['set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent'] as const;

function coreFor(name: ToolName, calls: unknown[], overrides: Partial<Core> = {}, replayed = false): Partial<Core> {
  const write = (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve({ response: TOOLS[name].response, replayed });
  };
  return { ...reading, [TOOLS[name].method]: write, ...overrides };
}

describe('[mcp:extended-edit-tools] the four content-editing tools', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:extended-edit-tools] they appear after the import tools in tools/list, with an English description that mentions the permission, revision and idempotency, and its sha256 goes in the span', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: coreFor('set_task_tags', []) });
    const tools = await listTools(app);
    expect(tools.slice(17, 21).map((tool) => tool.name)).toEqual(NAMES);
    for (const tool of tools.slice(17, 21)) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      for (const fragment of ['tasks:write permission of your connection', 'expectedRevision', 'idempotency', 'revision', 'Local only', 'does not detect a person edit']) expect(tool.description).toContain(fragment);
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['ref', 'expectedRevision', 'idempotencyKey']));
    }
    await callTool(app, 'set_task_tags', TOOLS.set_task_tags.args);
    const [span] = tracing.spansNamed('mcp_tool.call');
    const tool = tools.find((entry) => entry.name === 'set_task_tags');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(createHash('sha256').update(tool?.description ?? '', 'utf8').digest('hex'));
  });

  it.each(NAMES)('[mcp:extended-edit-tools] %s: turns the refs into ids in one core read, passes the id, the revision, the key and the clock to the core and responds with the new revision and the trace_id, without the text in the span', async (name) => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const resolved: (readonly string[])[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, { resolveTaskRefs: resolvingRefs([TASK, taskTwo()], resolved) }, true) });

    const result = await callTool(app, name, TOOLS[name].args);

    expect(resolved).toEqual([name === 'set_task_parent' ? ['TASK-1', 'TASK-2'] : ['TASK-1']]);
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ ...TOOLS[name].response, replayed: true, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TASK.id, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
    expect(result.structuredContent?.['revision']).toBe(4);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...TOOLS[name].response, replayed: true, trace_id: traceId }) }]);
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes))).not.toContain(SECRET);
  });

  it.each(NAMES)('[mcp:extended-edit-tools] %s: a task outside the token root is the not_found the core gives for the ref, without calling the core write', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, { ...withAuth(), resolveTaskRefs: refuse(new DomainFailure(notFound('task'))) }) });

    const result = await callTool(app, name, TOOLS[name].args);

    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(calls).toEqual([]);
  });

  it.each(NAMES)('[mcp:extended-edit-tools] %s: whatever the root, MCP reads neither the hierarchy nor the AI policy: inside it writes, and a "Local only" space gets the core forbidden', async (name) => {
    const calls: unknown[] = [];
    const blind: Partial<Core> = {
      getHierarchy: refuse(new DomainFailure(forbidden())),
      getAiPolicies: refuse(new DomainFailure(forbidden())),
    };
    const inside = createTestMcp({ core: coreFor(name, calls, { ...withAuth(), ...blind }) });
    expect((await callTool(inside.app, name, TOOLS[name].args)).isError).toBeUndefined();
    expect(calls).toHaveLength(1);

    const localOnly = createTestMcp({ core: coreFor(name, [], { ...withAuth(), ...blind, [TOOLS[name].method]: refuse(new DomainFailure(forbidden())) }) });
    expect(errorOf(await callTool(localOnly.app, name, TOOLS[name].args))).toMatchObject({ code: 'forbidden' });
  });

  it.each(NAMES)('[mcp:extended-edit-tools] %s: a different revision is conflict revision and a missing permission is forbidden with the scope, with the trace_id', async (name) => {
    const stale = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(conflict('revision'))) }) });
    const staleError = errorOf(await callTool(stale.app, name, TOOLS[name].args));
    expect(staleError).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });
    expect(staleError.message).toContain('Read the task again');
    expect(staleError.traceId).toMatch(TRACE_ID);

    const scope = 'tasks:write' as const;
    const empty = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(missingScope(scope))) }) });
    expect(errorOf(await callTool(empty.app, name, TOOLS[name].args))).toMatchObject({ code: 'forbidden', details: { scope } });
  });

  it.each(NAMES)('[mcp:extended-edit-tools] %s: without ref, revision or key, or with a ref that is not a task, it is validation without the value and without calling the core', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const withoutKey: Record<string, unknown> = { ...TOOLS[name].args };
    delete withoutKey['idempotencyKey'];

    const missing = errorOf(await callTool(app, name, { ...withoutKey, ref: SECRET, expectedRevision: 0 }));

    expect(missing.code).toBe('validation');
    const paths = (missing.details?.issues ?? []).map((issue) => issue.path.join('.'));
    expect(paths).toEqual(expect.arrayContaining(['arguments.ref', 'arguments.expectedRevision', 'arguments.idempotencyKey']));
    expect(JSON.stringify(missing)).not.toContain(SECRET);
    expect(calls).toEqual([]);
  });

  it('[mcp:extended-edit-tools] set_task_tags: a response with no tags says so, with an empty tags list', async () => {
    const { app } = createTestMcp({ core: coreFor('set_task_tags', [], { agentSetTaskTags: () => Promise.resolve({ response: { id: TASK.id, ref: 'TASK-1', revision: 5, tags: [] }, replayed: false }) }) });
    const result = await callTool(app, 'set_task_tags', { ref: 'TASK-1', expectedRevision: 4, remove: ['old'], idempotencyKey: 'e-11' });
    expect(result.structuredContent).toMatchObject({ ref: 'TASK-1', revision: 5, tags: [] });
  });

  it('[mcp:extended-edit-tools] set_task_tags: add only, remove only, and with no name it is validation', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor('set_task_tags', calls) });
    await callTool(app, 'set_task_tags', { ref: 'TASK-1', expectedRevision: 3, remove: ['old'], idempotencyKey: 'e-5' });
    expect(calls).toEqual([[expect.anything(), TASK.id, { expectedRevision: 3, remove: ['old'] }, 'e-5', T0]]);
    const empty = errorOf(await callTool(app, 'set_task_tags', { ref: 'TASK-1', expectedRevision: 3, add: [], idempotencyKey: 'e-6' }));
    expect(empty.code).toBe('validation');
    expect(calls).toHaveLength(1);
  });

  it('[mcp:extended-edit-tools] set_task_parent: null returns to the top level; a parent outside the root is not_found; a parent in another list carries the sentence "to move between lists, use propose_plan"', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor('set_task_parent', calls, {}) });
    const root = await callTool(app, 'set_task_parent', { ref: 'TASK-1', expectedRevision: 3, parentRef: null, idempotencyKey: 'e-7' });
    expect(calls).toEqual([[expect.anything(), TASK.id, { expectedRevision: 3, parentTaskId: null }, 'e-7', T0]]);
    expect(root.structuredContent).toMatchObject({ parentRef: 'TASK-2' });

    const noParent = createTestMcp({ core: coreFor('set_task_parent', [], { agentSetTaskParent: () => Promise.resolve({ response: { id: TASK.id, ref: 'TASK-1', revision: 4, parentTaskId: null, parentRef: null }, replayed: false }) }) });
    expect((await callTool(noParent.app, 'set_task_parent', { ref: 'TASK-1', expectedRevision: 3, parentRef: null, idempotencyKey: 'e-8' })).structuredContent).toMatchObject({ parentTaskId: null, parentRef: null });

    const otherList = createTestMcp({
      core: coreFor('set_task_parent', [], { agentSetTaskParent: refuse(new DomainFailure(validation([{ path: ['parentTaskId'], code: 'parent_outside_list' }]))) }),
    });
    const error = errorOf(await callTool(otherList.app, 'set_task_parent', TOOLS.set_task_parent.args));
    expect(error.code).toBe('validation');
    expect(error.message).toContain('to move between lists, use propose_plan');
    expect(error.details?.issues).toEqual([{ path: ['parentTaskId'], code: 'parent_outside_list' }]);
    const tool = (await listTools(otherList.app)).find((entry) => entry.name === 'set_task_parent');
    expect(tool?.description).toContain('to move between lists, use propose_plan');

    const writes: unknown[] = [];
    const parentOutside = createTestMcp({ core: coreFor('set_task_parent', writes, { ...withAuth(), resolveTaskRefs: resolvingRefs([TASK]) }) });
    expect(errorOf(await callTool(parentOutside.app, 'set_task_parent', TOOLS.set_task_parent.args))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(writes).toEqual([]);
  });

  it('[mcp:extended-edit-tools] set_task_parent: a parent in a "Local only" list, even inside the root, is the not_found the core write gives (it does not confirm it exists), as it came and without MCP reading the AI policy', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: coreFor('set_task_parent', calls, {
        getAiPolicies: refuse(new DomainFailure(forbidden())),
        agentSetTaskParent: (...args: unknown[]) => {
          calls.push(args);
          return Promise.reject(new DomainFailure(notFound('task')));
        },
      }),
    });

    const result = await callTool(app, 'set_task_parent', TOOLS.set_task_parent.args);

    expect(errorOf(result)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(errorOf(result).traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([[expect.anything(), TASK.id, TOOLS.set_task_parent.sent, TOOLS.set_task_parent.args.idempotencyKey, T0]]);
  });

  it('[mcp:extended-edit-tools] update_checklist: the response lists, per operation, the checklist and the item, and flags what did not change', async () => {
    const response = AgentUpdateChecklistResponse.parse({
      id: TASK.id,
      ref: 'TASK-1',
      revision: 3,
      results: [
        { op: 'create_checklist', checklistId: CHECKLIST_ID, itemId: null, changed: true },
        { op: 'set_item_checked', checklistId: CHECKLIST_ID, itemId: ITEM_ID, changed: false },
      ],
    });
    const { app } = createTestMcp({ core: coreFor('update_checklist', [], { agentUpdateChecklist: () => Promise.resolve({ response, replayed: false }) }) });
    const result = await callTool(app, 'update_checklist', { ref: 'TASK-1', expectedRevision: 3, ops: [{ op: 'create_checklist', name: 'Plan' }, { op: 'set_item_checked', itemId: ITEM_ID, checked: true }], idempotencyKey: 'e-9' });
    expect(result.structuredContent?.['results']).toEqual([
      { op: 'create_checklist', checklistId: CHECKLIST_ID, itemId: null, changed: true },
      { op: 'set_item_checked', checklistId: CHECKLIST_ID, itemId: ITEM_ID, changed: false },
    ]);
    const invalid = errorOf(await callTool(app, 'update_checklist', { ref: 'TASK-1', expectedRevision: 3, ops: [{ op: 'delete_item', itemId: ITEM_ID }], idempotencyKey: 'e-10' }));
    expect(invalid.code).toBe('validation');
  });
});
