import {
  FindTasksItem,
  FindTasksOutput,
  localDateIn,
  McpSessionView,
  notFound,
  validation,
  type ExecutionContextInput,
  type FindTasksInput,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  LIST_IN_FOLDER_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  NO_SCOPE_READS,
  OTHER_LIST_ID,
  STATUS_ID,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, field, listTools } from '../test-kit/harness.ts';
import { estimateTokens } from './budget.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const PERSON_ID = '019a0000-0000-7000-8000-000000001005';
const TIME_ZONE = 'America/Sao_Paulo';
const uuid = (n: number) => `019a0000-0000-7000-8000-0000000b${String(n).padStart(4, '0')}`;

const withAuth = (extra: Partial<Core> = {}): Partial<Core> => ({
  authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
  ...extra,
});

const sessionView = (now: Date) =>
  McpSessionView.parse({
    workspaceId: WORKSPACE_ID,
    agent: { actorId: AGENT_ACTOR_ID, name: 'Claude Code' },
    connection: { id: MCP_TOKEN_ID, name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace', path: [] }], expiresAt: null },
    person: { actorId: PERSON_ID, name: 'John', timezone: TIME_ZONE },
    now: now.toISOString(),
    today: localDateIn(now, TIME_ZONE),
    period: null,
  });

function found(n: number, overrides: Record<string, unknown> = {}): FindTasksItem {
  return FindTasksItem.parse({
    id: uuid(n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST_IN_FOLDER_ID,
    parentTaskId: null,
    statusId: STATUS_ID,
    statusGroup: 'active',
    priority: 'high',
    taskType: 'task',
    startDate: null,
    dueDate: '2026-11-20',
    assigneeActorId: PERSON_ID,
    estimateMinutes: null,
    position: 'a0',
    revision: 2,
    updatedByActorId: null,
    updatedAt: '2026-11-07T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    listPath: 'Work › Projects › Backlog',
    statusName: 'In progress',
    assigneeName: 'Ana',
    ...overrides,
  });
}

interface Asked {
  readonly input: FindTasksInput;
  readonly context: ExecutionContextInput;
  readonly argumentCount: number;
}

function poolCore(pool: readonly FindTasksItem[], asked: Asked[] = []): Partial<Core> {
  return {
    ...NO_SCOPE_READS,
    readAgentSessionView: (_context, at) => Promise.resolve(sessionView(at)),
    findTasks: (...args) => {
      const [context, input] = args;
      asked.push({ input, context, argumentCount: args.length });
      const limit = input.limit ?? 50;
      const items = pool.slice(0, limit);
      return Promise.resolve(FindTasksOutput.parse({ items, nextCursor: pool.length > limit ? `after-${String(limit)}` : null, total: pool.length }));
    },
  };
}

const tokensOf = (result: Awaited<ReturnType<typeof callTool>>): number => estimateTokens(JSON.stringify(result.structuredContent).length);

describe('[mcp:facts-from-text-as-fields] find_tasks overdue', () => {
  it('[mcp:facts-from-text-as-fields] overdue is true only for a due date before today outside the closed group: overdue, due today, in the future, with no due date and closed with a past due date', async () => {
    const late = found(1, { dueDate: '2026-11-22' });
    const dueToday = found(2, { dueDate: '2026-11-23' });
    const ahead = found(3, { dueDate: '2026-11-30', statusGroup: 'not_started' });
    const noDue = found(4, { dueDate: null });
    const closedLate = found(5, { dueDate: '2026-11-01', statusGroup: 'closed' });
    const { app, clock } = createTestMcp({ core: poolCore([late, dueToday, ahead, noDue, closedLate]) });
    clock.set(new Date('2026-11-23T02:00:00.000Z'));
    const before = await callTool(app, 'find_tasks', { statusGroups: ['not_started', 'active', 'closed'] });
    expect(before.structuredContent?.['today']).toBe('2026-11-22');
    expect(field(before, 'items', z.array(z.object({ ref: z.string(), overdue: z.boolean() }))).map(({ ref, overdue }) => [ref, overdue])).toEqual([
      ['TASK-1', false],
      ['TASK-2', false],
      ['TASK-3', false],
      ['TASK-4', false],
      ['TASK-5', false],
    ]);

    clock.set(new Date('2026-11-23T15:00:00.000Z'));
    const after = await callTool(app, 'find_tasks', { statusGroups: ['not_started', 'active', 'closed'] });
    expect(after.structuredContent?.['today']).toBe('2026-11-23');
    expect(field(after, 'items', z.array(z.object({ ref: z.string(), overdue: z.boolean() }))).map(({ ref, overdue }) => [ref, overdue])).toEqual([
      ['TASK-1', true],
      ['TASK-2', false],
      ['TASK-3', false],
      ['TASK-4', false],
      ['TASK-5', false],
    ]);
    expect(after.content).toEqual([{ type: 'text', text: JSON.stringify(after.structuredContent) }]);
  });

  it('[mcp:facts-from-text-as-fields] the description tells what overdue means', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((listed) => listed.name === 'find_tasks');
    expect(tool?.description).toContain('Each task carries overdue: true when its due date is before today and it is outside the closed group.');
  });
});

describe('[mcp:find-tasks-tool] find_tasks', () => {
  it('[mcp:find-tasks-tool] is listed after the task writes and before the renames, as a read, in English, with the filters and the rules the agent needs', async () => {
    const { app } = createTestMcp();
    const tools = await listTools(app);
    const at = tools.findIndex((listed) => listed.name === 'find_tasks');
    const tool = tools[at];

    expect(tools[at - 1]?.name).toBe('remove_reminder');
    expect(tools[at + 1]?.name).toBe('rename_space');
    expect(tool?.name).toBe('find_tasks');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toContain('due');
    expect(Object.keys(tool?.inputSchema.properties ?? {})).not.toContain('today');
    for (const part of ['overdue', 'assigneeActorIds', 'null inside the array', 'You never send the date', 'includeClosed', 'topLevelOnly', 'start again without it', 'truncated true']) {
      expect(tool?.description).toContain(part);
    }
    expect(tool?.description).toContain('Read: always allowed');
  });

  it('[mcp:find-tasks-tool] with the tasks of the core: structuredContent with the items, the today used, the total and the trace_id, each task with overdue, and the same JSON in the text', async () => {
    const asked: Asked[] = [];
    const late = found(1, { dueDate: '2026-11-20', assigneeName: 'Ana' });
    const closedLate = found(2, { dueDate: '2026-11-20', statusGroup: 'closed', statusName: 'Done', assigneeActorId: null, assigneeName: null, priority: null });
    const { app, clock } = createTestMcp({ core: poolCore([late, closedLate], asked) });
    clock.set(new Date('2026-11-23T15:00:00.000Z'));

    const result = await callTool(app, 'find_tasks', { sort: 'due', statusGroups: ['active', 'closed'] });

    expect(result.isError).not.toBe(true);
    const traceId = z.string().regex(TRACE_ID).parse(result.structuredContent?.['trace_id']);
    expect(result.structuredContent).toEqual({
      items: [
        { ...late, truncated: false, overdue: true },
        { ...closedLate, truncated: false, overdue: false },
      ],
      today: '2026-11-23',
      nextCursor: null,
      total: 2,
      trace_id: traceId,
    });
    expect(result.content).toEqual([
      {
        type: 'text',
        text: JSON.stringify({ items: [{ ...late, truncated: false, overdue: true }, { ...closedLate, truncated: false, overdue: false }], today: '2026-11-23', nextCursor: null, total: 2, trace_id: traceId }),
      },
    ]);
    expect(asked).toEqual([
      {
        context: { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID, traceId },
        input: { sort: 'due', statusGroups: ['active', 'closed'], includeClosed: false, topLevelOnly: false, limit: 50, today: '2026-11-23' },
        argumentCount: 2,
      },
    ]);
  });

  it('[mcp:find-tasks-tool] the today comes from the time zone of the person, not from the clock in UTC, and the null of assignee and priority reach the core', async () => {
    const asked: Asked[] = [];
    const { app, clock } = createTestMcp({ core: poolCore([], asked) });
    clock.set(new Date('2026-11-24T01:30:00.000Z'));

    const result = await callTool(app, 'find_tasks', { due: { overdue: true }, assigneeActorIds: [PERSON_ID, null], priorities: ['urgent', null] });

    expect(result.structuredContent).toMatchObject({ items: [], today: '2026-11-23', total: 0, nextCursor: null });
    expect((await listTools(app)).find((tool) => tool.name === 'find_tasks')?.description).toContain('today is the one of the person who created your connection, in their time zone, and it comes back in the response as today');
    expect(asked[0]?.input).toMatchObject({ today: '2026-11-23', due: { overdue: true }, assigneeActorIds: [PERSON_ID, null], priorities: ['urgent', 'none'] });
  });

  it('[mcp:find-tasks-tool] with a root on a space the core still gets only the token context and the input: the core reads the token scope and filters before the page limit', async () => {
    const asked: Asked[] = [];
    const { app } = createTestMcp({ core: withAuth(poolCore([found(1)], asked)) });

    const result = await callTool(app, 'find_tasks', { listIds: [LIST_IN_FOLDER_ID] });

    expect(result.isError).not.toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.argumentCount).toBe(2);
    expect(asked[0]?.context).toMatchObject({ tokenId: MCP_TOKEN_ID });
    expect(asked[0]?.input.listIds).toEqual([LIST_IN_FOLDER_ID]);
  });

  it('[mcp:find-tasks-tool] a list outside the root is not_found with the list resource, never ignored, and the response names nothing of it', async () => {
    const core = {
      readAgentSessionView: (_context: ExecutionContextInput, now: Date) => Promise.resolve(sessionView(now)),
      findTasks: (_context: ExecutionContextInput, input: FindTasksInput) =>
        input.listIds?.includes(OTHER_LIST_ID) === true ? Promise.reject(new DomainFailure(notFound('list'))) : Promise.resolve(FindTasksOutput.parse({ items: [], nextCursor: null, total: 0 })),
    };
    const { app } = createTestMcp({ core: withAuth(core) });

    const outside = await callTool(app, 'find_tasks', { listIds: [LIST_IN_FOLDER_ID, OTHER_LIST_ID] });

    expect(outside.isError).toBe(true);
    expect(errorOf(outside)).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
    expect(JSON.stringify(outside)).not.toContain(OTHER_LIST_ID);
    expect((await callTool(app, 'find_tasks', { listIds: [LIST_IN_FOLDER_ID] })).isError).not.toBe(true);
  });

  it('[mcp:find-tasks-tool] a cursor from another filter is validation on cursor with the sentence to start again without it', async () => {
    const { app } = createTestMcp({
      core: {
        readAgentSessionView: (_context, now) => Promise.resolve(sessionView(now)),
        findTasks: () => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]))),
      },
    });

    const result = await callTool(app, 'find_tasks', { cursor: 'after-1' });

    expect(result.isError).toBe(true);
    expect(errorOf(result)).toMatchObject({
      code: 'validation',
      message: 'The cursor belongs to another query (other filters, sort or tool). Start again without a cursor.',
      details: { issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] },
    });
  });

  it('[mcp:find-tasks-tool] the arguments are checked before the core: due.none with another condition and a reversed period are validation with the path', async () => {
    const { app } = createTestMcp();

    const none = await callTool(app, 'find_tasks', { due: { none: true, from: '2026-11-23' } });
    const period = await callTool(app, 'find_tasks', { updatedFrom: '2026-11-23T00:00:00.000Z', updatedTo: '2026-11-22T00:00:00.000Z' });
    const priority = await callTool(app, 'find_tasks', { priorities: ['none'] });

    expect(errorOf(none)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'due', 'none'], code: 'custom' }] } });
    expect(errorOf(period)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'updatedTo'], code: 'custom' }] } });
    expect(errorOf(priority)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'priorities', '0'], code: 'invalid_value' }] } });
  });

  it('[mcp:find-tasks-tool] over the size limit the page is cut and asked again at the size that fits, with the cursor of the core and the description to continue', async () => {
    const pool = Array.from({ length: 12 }, (_, index) => found(index + 1, { title: `Long Task ${String(index + 1)} ${'x'.repeat(300)}` }));
    const asked: Asked[] = [];
    const { app } = createTestMcp({ core: poolCore(pool, asked), deps: { responseTokenLimit: 1500 } });

    const result = await callTool(app, 'find_tasks', { limit: 12 });

    const items = field(result, 'items', z.array(z.object({ ref: z.string(), truncated: z.boolean() })));
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThan(12);
    expect(items.map((item) => item.ref)).toEqual(pool.slice(0, items.length).map((task) => task.ref));
    expect(items.every((item) => !item.truncated)).toBe(true);
    expect(asked.map((call) => call.input.limit)).toEqual([12, items.length]);
    expect(asked.map((call) => call.argumentCount)).toEqual([2, 2]);
    expect(result.structuredContent?.['nextCursor']).toBe(`after-${String(items.length)}`);
    expect(result.structuredContent?.['total']).toBe(12);
    expect((await listTools(app)).find((tool) => tool.name === 'find_tasks')?.description).toContain('when nextCursor is not null, repeat the call with it as cursor');
    expect(tokensOf(result)).toBeLessThanOrEqual(1500);
  });

  it('[mcp:find-tasks-tool] a page that fits the limit is asked to the core once, with its own cursor', async () => {
    const asked: Asked[] = [];
    const { app } = createTestMcp({ core: poolCore([found(1), found(2), found(3)], asked) });

    const all = await callTool(app, 'find_tasks', { limit: 2 });

    expect(field(all, 'items', z.array(z.unknown()))).toHaveLength(2);
    expect(all.structuredContent?.['nextCursor']).toBe('after-2');
    expect(asked).toHaveLength(1);
  });

  it('[mcp:find-tasks-tool] nothing found is an empty page with total 0 and no cursor, asked to the core once', async () => {
    const asked: Asked[] = [];
    const { app } = createTestMcp({ core: poolCore([], asked) });

    const result = await callTool(app, 'find_tasks', {});

    expect(field(result, 'items', z.array(z.unknown()))).toEqual([]);
    expect(result.structuredContent?.['total']).toBe(0);
    expect(result.structuredContent?.['nextCursor']).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('[mcp:find-tasks-tool] a task that alone goes over the limit comes with the custom fields left out and truncated true; the title stays when that is enough', async () => {
    const fieldsOf = Object.fromEntries([1, 2, 3].map((n) => [uuid(900 + n), 'v'.repeat(1000)]));
    const bare = found(1, { title: '' });
    const big = found(1, { title: 'T'.repeat(500), fields: fieldsOf });
    const measure = createTestMcp({ core: poolCore([bare]), deps: { responseTokenLimit: 100_000 } });
    const baseline = tokensOf(await callTool(measure.app, 'find_tasks', {}));
    const { app } = createTestMcp({ core: poolCore([big]), deps: { responseTokenLimit: baseline + 400 } });

    const result = await callTool(app, 'find_tasks', {});

    const [task] = field(result, 'items', z.array(z.object({ title: z.string(), fields: z.record(z.string(), z.unknown()), truncated: z.boolean() })));
    expect(task).toEqual({ title: 'T'.repeat(500), fields: {}, truncated: true });
    expect((await listTools(app)).find((tool) => tool.name === 'find_tasks')?.description).toContain('A task that alone goes over the size limit comes with truncated true (custom fields left out, title shortened: use get_item for the rest)');
    expect(tokensOf(result)).toBeLessThanOrEqual(baseline + 400);
  });

  it('[mcp:find-tasks-tool] a task whose title alone is still too big has the title cut to what fits, a prefix of the original, and truncated true', async () => {
    const title = 'Long Title '.repeat(40);
    const bare = found(1, { title: '' });
    const measure = createTestMcp({ core: poolCore([bare]), deps: { responseTokenLimit: 100_000 } });
    const baseline = tokensOf(await callTool(measure.app, 'find_tasks', {}));
    const { app } = createTestMcp({ core: poolCore([found(1, { title })]), deps: { responseTokenLimit: baseline + 100 } });

    const result = await callTool(app, 'find_tasks', {});

    const [task] = field(result, 'items', z.array(z.object({ title: z.string(), truncated: z.boolean() })));
    expect(task?.truncated).toBe(true);
    expect(task?.title.length).toBeGreaterThan(0);
    expect(task?.title.length).toBeLessThan(title.length);
    expect(title.startsWith(task?.title ?? 'x')).toBe(true);
    expect(tokensOf(result)).toBeLessThanOrEqual(baseline + 100);
  });
});
