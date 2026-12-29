import { AgentReminder, forbidden, notFound, missingScope, Recurrence, TaskId, TaskLink, TaskOutput, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, MCP_TOKEN_ID, MCP_TOKEN_TEXT, resolvingRefs, TASK, WORKSPACE_ID, AUTH } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const OTHER_TASK_ID = TASK.id.replace(/1$/, '2');
const LINK_ID = '019a0000-0000-7000-8000-000000009101';
const REMINDER_ID = '019a0000-0000-7000-8000-000000009102';
const AT = { kind: 'at', at: '2026-11-30T12:00:00Z' } as const;

const withAuth = (): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
});

const taskTwo = (overrides: Record<string, unknown> = {}) => TaskOutput.parse({ ...TASK, id: OTHER_TASK_ID, ref: 'TASK-2', ...overrides });
const reading: Partial<Core> = { resolveTaskRefs: resolvingRefs([TASK, taskTwo()]) };
const itemReading: Partial<Core> = {
  getTask: () => Promise.resolve(TASK),
  listSubtasks: () => Promise.resolve({ items: [] }),
  listTaskTags: () => Promise.resolve({ items: [] }),
};
const refuse = (error: DomainFailure) => () => Promise.reject(error);
const linkTo = (relation: 'blocks' | 'blocked_by' | 'related') => ({
  id: LINK_ID,
  relation,
  task: { id: OTHER_TASK_ID, ref: 'TASK-2', title: 'Another task', listId: TASK.listId, statusId: TASK.statusId, statusGroup: 'active' },
});
const reminder = (fireAt: string | null) => ({ id: REMINDER_ID, trigger: AT, fireAt, state: 'scheduled' }) as const;

const TOOLS = {
  link_tasks: {
    method: 'agentLinkTasks',
    args: { ref: 'TASK-1', otherRef: 'TASK-2', kind: 'blocks', idempotencyKey: 'w-1' },
    sent: { otherTaskId: OTHER_TASK_ID, kind: 'blocks' },
    response: { id: TASK.id, ref: 'TASK-1', link: linkTo('blocks') },
  },
  unlink_tasks: {
    method: 'agentUnlinkTasks',
    args: { ref: 'TASK-1', linkId: LINK_ID, idempotencyKey: 'w-2' },
    sent: { linkId: LINK_ID },
    response: { id: TASK.id, ref: 'TASK-1', linkId: LINK_ID },
  },
  set_task_recurrence: {
    method: 'agentSetTaskRecurrence',
    args: { ref: 'TASK-1', recurrence: { rule: { kind: 'daily' }, from: 'due' }, idempotencyKey: 'w-3' },
    sent: { recurrence: { rule: { kind: 'daily' }, from: 'due' } },
    response: { id: TASK.id, ref: 'TASK-1', recurrence: { rule: { kind: 'daily' }, from: 'due' } },
  },
  add_reminder: {
    method: 'agentAddReminder',
    args: { ref: 'TASK-1', trigger: AT, idempotencyKey: 'w-4' },
    sent: { trigger: AT },
    response: { id: TASK.id, ref: 'TASK-1', reminder: reminder('2026-11-30T12:00:00.000Z') },
  },
  remove_reminder: {
    method: 'agentRemoveReminder',
    args: { ref: 'TASK-1', reminderId: REMINDER_ID, idempotencyKey: 'w-5' },
    sent: { reminderId: REMINDER_ID },
    response: { id: TASK.id, ref: 'TASK-1', reminderId: REMINDER_ID },
  },
} as const;

type ToolName = keyof typeof TOOLS;
const NAMES = ['link_tasks', 'unlink_tasks', 'set_task_recurrence', 'add_reminder', 'remove_reminder'] as const;

function coreFor(name: ToolName, calls: unknown[], overrides: Partial<Core> = {}, response: unknown = TOOLS[name].response, replayed = false): Partial<Core> {
  const write = (...args: unknown[]) => {
    calls.push(args);
    return Promise.resolve({ response, replayed });
  };
  return { ...reading, [TOOLS[name].method]: write, ...overrides };
}

describe('[mcp:task-writes-tools] the five task writes', () => {
  it('[mcp:task-writes-tools] they come after the navigation reads in tools/list, as writes, with an English description of the permission, the revision and idempotency', async () => {
    const tools = await listTools(createTestMcp().app);
    const first = tools.findIndex((tool) => tool.name === NAMES[0]);
    const written = tools.slice(first, first + NAMES.length);
    expect(written.map((tool) => tool.name)).toEqual(NAMES);
    for (const tool of written) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      for (const fragment of ['permission of your connection', 'tasks:write permission', 'does not raise the task revision', 'expectedRevision', 'idempotency', 'Local only', 'inside one of the places of your connection']) {
        expect(tool.description).toContain(fragment);
      }
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(['ref', 'idempotencyKey']));
      expect(tool.inputSchema.required).not.toContain('expectedRevision');
    }
  });

  it.each(NAMES)('[mcp:task-writes-tools] %s: turns the refs into ids in one core read, passes the id, the input, the key and the clock to the core, and responds with the trace_id', async (name) => {
    const calls: unknown[] = [];
    const resolved: (readonly string[])[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, { resolveTaskRefs: resolvingRefs([TASK, taskTwo()], resolved) }) });

    const result = await callTool(app, name, TOOLS[name].args);

    expect(resolved).toEqual([name === 'link_tasks' ? ['TASK-1', 'TASK-2'] : ['TASK-1']]);
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ ...TOOLS[name].response, replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, TASK.id, TOOLS[name].sent, TOOLS[name].args.idempotencyKey, T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ ...TOOLS[name].response, replayed: false, trace_id: traceId }) }]);
  });

  it.each(NAMES)('[mcp:task-writes-tools] %s: a repetition with the same key says replay, with replayed true', async (name) => {
    const { app } = createTestMcp({ core: coreFor(name, [], {}, TOOLS[name].response, true) });
    const result = await callTool(app, name, TOOLS[name].args);
    expect(result.structuredContent?.['replayed']).toBe(true);
    expect((await listTools(app)).find((tool) => tool.name === name)?.description).toContain('returns the stored response, with no new effect');
  });

  it.each(NAMES)('[mcp:task-writes-tools] %s: a task outside the token root is the not_found the core gives for the ref, without calling the core write', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls, { ...withAuth(), resolveTaskRefs: refuse(new DomainFailure(notFound('task'))) }) });
    const error = errorOf(await callTool(app, name, TOOLS[name].args));
    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(error.message).toBe('Not found, or outside your reach: the places of your connection.');
    expect(calls).toEqual([]);
  });

  it.each(NAMES)('[mcp:task-writes-tools] %s: a "Local only" space gets the core forbidden (MCP reads no AI policy), and a missing permission is forbidden with the scope', async (name) => {
    const localOnly = createTestMcp({
      core: coreFor(name, [], {
        ...withAuth(),
        getAiPolicies: refuse(new DomainFailure(notFound('space'))),
        [TOOLS[name].method]: refuse(new DomainFailure(forbidden())),
      }),
    });
    const refused = errorOf(await callTool(localOnly.app, name, TOOLS[name].args));
    expect(refused.code).toBe('forbidden');
    expect(refused.traceId).toMatch(TRACE_ID);

    const scope = 'tasks:write' as const;
    const empty = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(missingScope(scope))) }) });
    expect(errorOf(await callTool(empty.app, name, TOOLS[name].args))).toMatchObject({ code: 'forbidden', details: { scope } });
  });

  it.each(NAMES)('[mcp:task-writes-tools] %s: without the key, or with a ref that is not a task, it is validation without calling the core', async (name) => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: coreFor(name, calls) });
    const missing = errorOf(await callTool(app, name, { ...TOOLS[name].args, ref: 'DOC-1', idempotencyKey: undefined }));
    expect(missing.code).toBe('validation');
    expect((missing.details?.issues ?? []).map((issue) => issue.path.join('.'))).toEqual(expect.arrayContaining(['arguments.ref', 'arguments.idempotencyKey']));
    expect(calls).toEqual([]);
  });

  it('[mcp:task-writes-tools] link_tasks: the other task outside the root is the not_found of its ref (no write), and in a "Local only" list inside it, the not_found of the core write, as it came', async () => {
    const calls: unknown[] = [];
    const outside = createTestMcp({ core: coreFor('link_tasks', calls, { ...withAuth(), resolveTaskRefs: resolvingRefs([TASK]) }) });
    expect(errorOf(await callTool(outside.app, 'link_tasks', TOOLS.link_tasks.args))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(calls).toEqual([]);
    const hidden = createTestMcp({
      core: coreFor('link_tasks', [], {
        getAiPolicies: refuse(new DomainFailure(forbidden())),
        agentLinkTasks: (...args: unknown[]) => {
          calls.push(args);
          return Promise.reject(new DomainFailure(notFound('task')));
        },
      }),
    });
    const error = errorOf(await callTool(hidden.app, 'link_tasks', TOOLS.link_tasks.args));
    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(error.traceId).toMatch(TRACE_ID);
    expect(calls).toEqual([[expect.anything(), TASK.id, TOOLS.link_tasks.sent, TOOLS.link_tasks.args.idempotencyKey, T0]]);
  });

  it('[mcp:task-writes-tools] link_tasks: the response names each kind of link', async () => {
    for (const relation of ['blocked_by', 'related'] as const) {
      const { app } = createTestMcp({ core: coreFor('link_tasks', [], {}, { id: TASK.id, ref: 'TASK-1', link: linkTo(relation) }) });
      expect((await callTool(app, 'link_tasks', { ...TOOLS.link_tasks.args, kind: relation })).structuredContent).toMatchObject({ ref: 'TASK-1', link: { relation, task: { ref: 'TASK-2' } } });
    }
  });

  it('[mcp:task-writes-tools] add_reminder: a reminder with no time yet (task closed) says so, with fireAt null', async () => {
    const { app } = createTestMcp({ core: coreFor('add_reminder', [], {}, { id: TASK.id, ref: 'TASK-1', reminder: reminder(null) }) });
    expect((await callTool(app, 'add_reminder', TOOLS.add_reminder.args)).structuredContent).toMatchObject({ reminder: { id: REMINDER_ID, fireAt: null, state: 'scheduled' } });
  });

  it('[mcp:task-writes-tools] each refusal code of a link or a reminder has a sentence for the agent, with the code in the details', async () => {
    const cases = [
      ['link_tasks', 'self_link', 'linked to itself'],
      ['link_tasks', 'links_limit', '200 manual links between tasks'],
      ['link_tasks', 'already_linked', 'already have this link'],
      ['link_tasks', 'opposite_link', 'opposite direction'],
      ['link_tasks', 'would_cycle', 'cycle of blocks'],
      ['add_reminder', 'due_date_required', 'needs a due date'],
      ['add_reminder', 'in_the_past', 'already passed'],
    ] as const;
    for (const [name, code, sentence] of cases) {
      const path = name === 'link_tasks' ? 'otherTaskId' : 'trigger';
      const { app } = createTestMcp({ core: coreFor(name, [], { [TOOLS[name].method]: refuse(new DomainFailure(validation([{ path: [path], code }]))) }) });
      const error = errorOf(await callTool(app, name, TOOLS[name].args));
      expect(error.code, code).toBe('validation');
      expect(error.message, code).toContain(sentence);
      expect(error.details?.issues).toEqual([{ path: [path], code }]);
    }
  });

  it('[mcp:task-writes-tools] the response of the rules and the triggers', async () => {
    const rule = (value: Recurrence['rule'], from: Recurrence['from'] = 'due'): Recurrence => ({ rule: value, from });
    const rules = [null, rule({ kind: 'daily' }, 'closed'), rule({ kind: 'weekly', weekdays: [1, 3] }), rule({ kind: 'monthly' }), rule({ kind: 'every_n_days', interval: 3 })];
    for (const recurrence of rules) {
      const { app } = createTestMcp({ core: coreFor('set_task_recurrence', [], {}, { id: TASK.id, ref: 'TASK-1', recurrence }) });
      expect((await callTool(app, 'set_task_recurrence', { ...TOOLS.set_task_recurrence.args, recurrence })).structuredContent).toMatchObject({ ref: 'TASK-1', recurrence });
    }
    for (const trigger of [AT, { kind: 'before_due', daysBefore: 2, time: '09:00' }] as const) {
      const { app } = createTestMcp({ core: coreFor('add_reminder', [], {}, { id: TASK.id, ref: 'TASK-1', reminder: { ...reminder(null), trigger } }) });
      expect((await callTool(app, 'add_reminder', { ...TOOLS.add_reminder.args, trigger })).structuredContent).toMatchObject({ reminder: { trigger } });
    }
    const tools = await listTools(createTestMcp().app);
    expect(tools.find((tool) => tool.name === 'set_task_recurrence')?.description).toContain('weekdays: 0 (Sunday) to 6 (Saturday)');
    expect(tools.find((tool) => tool.name === 'add_reminder')?.description).toContain('before_due { daysBefore 0 to 365, time HH:MM }');
  });

  it('[mcp:task-writes-tools] get_item carries the rule and the reminders, with the link id, and the JSON lists them; without them, null and empty', async () => {
    const recurrence = Recurrence.parse({ rule: { kind: 'weekly', weekdays: [5] }, from: 'closed' });
    const reminders = AgentReminder.array().parse([reminder('2026-11-30T12:00:00.000Z'), { ...reminder(null), id: LINK_ID.replace(/1$/, '9'), trigger: { kind: 'before_due', daysBefore: 1, time: '08:00' } }]);
    const taskId = TaskId.parse(TASK.id);
    const { app } = createTestMcp({
      core: {
        ...itemReading,
        getTaskRecurrence: () => Promise.resolve({ taskId, recurrence }),
        listTaskReminderSummaries: () => Promise.resolve(reminders),
        listTaskLinks: () => Promise.resolve({ taskId, items: [TaskLink.parse(linkTo('related'))] }),
      },
    });

    const result = await callTool(app, 'get_item', { ref: 'TASK-1' });
    expect(result.isError, JSON.stringify(result.structuredContent)).toBeUndefined();

    expect(result.structuredContent?.['recurrence']).toEqual(recurrence);
    expect(result.structuredContent?.['reminders']).toEqual(reminders);
    expect(z.array(z.unknown()).parse(result.structuredContent?.['reminders'])).toHaveLength(2);
    expect(result.structuredContent?.['links']).toMatchObject({ total: 1, items: [{ id: LINK_ID, relation: 'related' }] });

    const plain = createTestMcp({ core: itemReading });
    const bare = await callTool(plain.app, 'get_item', { ref: 'TASK-1' });
    expect(bare.structuredContent).toMatchObject({ recurrence: null, reminders: [] });
    expect(JSON.stringify(bare.structuredContent)).toContain('"recurrence":null,"reminders":[]');
  });
});
