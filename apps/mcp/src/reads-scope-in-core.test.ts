import { FolderId, ActivityEntry, ListId, notFound, SpaceId, TaskOutput, type DomainResource } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_ACTOR_ID,
  docOutput,
  FOLDER_ID,
  LIST_IN_FOLDER_ID,
  MCP_TOKEN_TEXT,
  PLAN_ID,
  planOutput,
  SPACE_ID,
  TASK,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, post, type TestMcp } from '../test-kit/harness.ts';
import { toolErrorOf } from './errors.ts';
import { RESOURCE_NOT_FOUND } from './resources.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const AT = '2026-11-23T12:00:00.000Z';

const SCOPE_READS = ['getHierarchy', 'getAiPolicies'] as const;

const LIST_PATH = {
  list: { id: ListId.parse(LIST_IN_FOLDER_ID), name: 'Scripts' },
  space: { id: SpaceId.parse(SPACE_ID), name: 'Marketing' },
  folders: [{ id: FolderId.parse(FOLDER_ID), name: 'Releases' }],
};

const entry = (n: number, detail: unknown) =>
  ActivityEntry.parse({
    id: `019a0000-0000-7000-8000-0000000d${String(n).padStart(4, '0')}`,
    operation: 'add_link',
    revision: null,
    createdAt: AT,
    actor: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Claude Code' },
    session: null,
    changes: [],
    detail,
  });

function recordingCore(options: { refuse?: { read: keyof Core; resource: DomainResource }; overrides?: Partial<Core> } = {}) {
  const calls: string[] = [];
  const answer =
    <Result,>(name: keyof Core, value: Result) =>
    (): Promise<Result> => {
      calls.push(name);
      if (options.refuse?.read === name) return Promise.reject(new DomainFailure(notFound(options.refuse.resource)));
      return Promise.resolve(value);
    };
  const scopeReads = Object.fromEntries(
    SCOPE_READS.map((name) => [
      name,
      () => {
        calls.push(name);
        return Promise.reject(new Error(`MCP must not read the scope: ${name}`));
      },
    ]),
  );
  const core: Partial<Core> = {
    ...scopeReads,
    authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
    getTask: answer('getTask', TASK),
    getDoc: answer('getDoc', docOutput()),
    listTasks: answer('listTasks', { items: [], nextCursor: null, total: 0 }),
    getListStatuses: answer('getListStatuses', []),
    getListPath: answer('getListPath', LIST_PATH),
    listFields: answer('listFields', { items: [] }),
    listComments: answer('listComments', { items: [], nextCursor: null }),
    listTaskActivity: answer('listTaskActivity', { items: [], nextCursor: null }),
    listTaskTags: answer('listTaskTags', { items: [] }),
    listSubtasks: answer('listSubtasks', { items: [] }),
    getTaskContentSummary: answer('getTaskContentSummary', { checklists: [], fields: [], comments: { total: 0, latest: [] } }),
    listTaskLinks: answer('listTaskLinks', { taskId: TASK.id, items: [] }),
    getTaskRecurrence: answer('getTaskRecurrence', { taskId: TASK.id, recurrence: null }),
    listTaskReminderSummaries: answer('listTaskReminderSummaries', []),
    getPlan: answer('getPlan', planOutput({ kind: 'move', count: 2 })),
    ...options.overrides,
  };
  return { calls, core };
}

const READS: readonly { tool: string; args: Record<string, unknown>; reads: readonly (keyof Core)[]; resource: DomainResource }[] = [
  {
    tool: 'get_item',
    args: { ref: 'TASK-1' },
    reads: ['getTask', 'listTaskTags', 'listSubtasks', 'getTaskContentSummary', 'listTaskLinks', 'getTaskRecurrence', 'listTaskReminderSummaries'],
    resource: 'task',
  },
  { tool: 'get_item', args: { ref: 'DOC-7' }, reads: ['getDoc'], resource: 'doc' },
  { tool: 'list_tasks', args: { listId: LIST_IN_FOLDER_ID }, reads: ['listTasks', 'getListStatuses'], resource: 'list' },
  { tool: 'get_list', args: { listId: LIST_IN_FOLDER_ID }, reads: ['getListPath', 'getListStatuses', 'listFields'], resource: 'list' },
  { tool: 'list_comments', args: { ref: 'TASK-1' }, reads: ['getTask', 'listComments'], resource: 'task' },
  { tool: 'get_task_activity', args: { ref: 'TASK-1' }, reads: ['getTask', 'listTaskActivity'], resource: 'task' },
  { tool: 'get_plan', args: { planId: PLAN_ID }, reads: ['getPlan'], resource: 'plan' },
];

const Failure = z.object({
  error: z.object({
    code: z.number(),
    message: z.string(),
    data: z.object({ error: z.object({ code: z.string(), message: z.string(), traceId: z.string(), details: z.record(z.string(), z.unknown()).optional() }) }),
  }),
});
const Read = z.object({ result: z.object({ contents: z.array(z.object({ text: z.string() })).length(1) }) });

const asItCame = (resource: DomainResource, traceId: string) => toolErrorOf(new DomainFailure(notFound(resource)), traceId).body;

async function readResource(app: TestMcp['app']) {
  const response = await post(app, { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'app://doc/DOC-7' } });
  const body: unknown = await response.json();
  const failure = Failure.safeParse(body);
  if (failure.success) return { failure: failure.data.error, text: undefined };
  return { failure: undefined, text: Read.parse(body).result.contents[0]?.text };
}

describe('[mcp:reads-scope-in-core] the item reads leave the token scope to the core', () => {
  for (const read of READS) {
    const name = `${read.tool} (${read.resource})`;

    it(`[mcp:reads-scope-in-core] ${name} calls only its core reads, never the hierarchy, the policies or the lists of the root`, async () => {
      const { calls, core } = recordingCore();
      const { app } = createTestMcp({ core });

      const result = await callTool(app, read.tool, read.args);

      expect(result.isError).toBeUndefined();
      expect(calls).toEqual(read.reads);
      for (const scopeRead of SCOPE_READS) expect(calls).not.toContain(scopeRead);
    });

    it(`[mcp:reads-scope-in-core] ${name} gives back the core not_found as it came, with the trace_id, and reads nothing after it`, async () => {
      const [first] = read.reads;
      if (first === undefined) throw new Error('a read with no core read');
      const { calls, core } = recordingCore({ refuse: { read: first, resource: read.resource } });
      const { app } = createTestMcp({ core });

      const result = await callTool(app, read.tool, read.args);

      expect(result.isError).toBe(true);
      const body = errorOf(result);
      expect(body.traceId).toMatch(TRACE_ID);
      expect(body).toEqual(asItCame(read.resource, body.traceId));
      expect(body).toMatchObject({ code: 'not_found', details: { resource: read.resource } });
      expect(result.structuredContent?.['error']).toEqual(body);
      expect(z.tuple([z.object({ type: z.literal('text'), text: z.string() })]).parse(result.content)[0].text).toContain(`"traceId":"${body.traceId}"`);
      expect(calls).toEqual([first]);
    });
  }

  it('[mcp:reads-scope-in-core] the app://doc/DOC-n resource calls only getDoc, and its not_found is -32002 with the ErrorResponse and the trace_id', async () => {
    const reading = recordingCore();
    const read = await readResource(createTestMcp({ core: reading.core }).app);
    expect(read.text).toContain('DOC-7');
    expect(reading.calls).toEqual(['getDoc']);

    const refusing = recordingCore({ refuse: { read: 'getDoc', resource: 'doc' } });
    const { failure } = await readResource(createTestMcp({ core: refusing.core }).app);
    expect(failure?.code).toBe(RESOURCE_NOT_FOUND);
    const traceId = failure?.data.error.traceId ?? '';
    expect(traceId).toMatch(TRACE_ID);
    expect(failure?.data.error).toEqual(asItCame('doc', traceId));
    expect(refusing.calls).toEqual(['getDoc']);
  });

  it('[mcp:reads-scope-in-core] get_item and list_comments refuse the archived task the core returned (within the scope), reading nothing else', async () => {
    for (const tool of ['get_item', 'list_comments']) {
      const asked: string[] = [];
      const { calls, core } = recordingCore({ overrides: { getTask: (_ctx, ref) => (asked.push(ref), Promise.resolve({ ...TASK, archivedAt: AT })) } });
      const result = await callTool(createTestMcp({ core }).app, tool, { ref: 'TASK-1' });
      const body = errorOf(result);
      expect(body.traceId).toMatch(TRACE_ID);
      expect(body).toEqual(asItCame('task', body.traceId));
      expect(asked).toEqual(['TASK-1']);
      expect(calls).toEqual([]);
    }
  });

  it('[mcp:reads-scope-in-core] get_task_activity puts ref null when the core getTask of the other end refuses, and keeps the ref when it answers', async () => {
    const OTHER = TaskOutput.parse({ ...TASK, id: '019a0000-0000-7000-8000-00000000e002', ref: 'TASK-2' });
    const link = (ref: string) => ({ kind: 'link', linkId: '019a0000-0000-7000-8000-00000000e009', relation: 'related', otherKind: 'task', ref });
    const asked: string[] = [];
    const { calls, core } = recordingCore({
      overrides: {
        getTask: (_ctx, ref) => {
          asked.push(ref);
          if (ref === 'TASK-1') return Promise.resolve(TASK);
          if (ref === 'TASK-2') return Promise.resolve(OTHER);
          return Promise.reject(new DomainFailure(notFound('task')));
        },
        listTaskActivity: () => Promise.resolve({ items: [entry(1, link('TASK-2')), entry(2, link('TASK-3'))], nextCursor: null }),
      },
    });

    const result = await callTool(createTestMcp({ core }).app, 'get_task_activity', { ref: 'TASK-1' });

    expect(result.structuredContent?.['items']).toMatchObject([{ detail: { kind: 'link', ref: 'TASK-2' } }, { detail: { kind: 'link', ref: null } }]);
    expect(asked).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
    for (const scopeRead of SCOPE_READS) expect(calls).not.toContain(scopeRead);
  });
});
