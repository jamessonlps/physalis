import { AppendToDocResponse, CreateCommentResponse, EditDocResponse, forbidden, notFound, TaskOutput, type DomainResource } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTOR_ID,
  DOC_ID,
  FOLDER_ID,
  LIST_IN_FOLDER_ID,
  MCP_TOKEN_ID,
  MCP_TOKEN_TEXT,
  planOutput,
  planTaskId,
  resolvingRefs,
  SPACE_ID,
  TASK,
  WORKSPACE_ID,
  AUTH,
} from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, T0 } from '../test-kit/harness.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const OTHER_TASK = TaskOutput.parse({ ...TASK, id: TASK.id.replace(/1$/, '2'), ref: 'TASK-2' });
const LINK_ID = '019a0000-0000-7000-8000-000000009101';
const REMINDER_ID = '019a0000-0000-7000-8000-000000009102';
const OPERATION_ID = '019a0000-0000-7000-8000-000000006101';
const COMMENT_ID = '019a0000-0000-7000-8000-000000005001';
const AT = { kind: 'at', at: '2026-11-30T12:00:00Z' } as const;

const READS = ['getTask', 'getDoc', 'getHierarchy', 'getAiPolicies'] as const;

interface WriteCase {
  readonly method: keyof Core;
  readonly args: Record<string, unknown>;
  readonly target: unknown;
  readonly refs: readonly string[] | null;
  readonly resource: DomainResource;
  readonly response: unknown;
}

const comment = CreateCommentResponse.parse({
  id: COMMENT_ID,
  taskId: TASK.id,
  author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' },
  session: null,
  bodyMd: 'Text.',
  createdAt: '2026-11-15T12:00:00.000Z',
  editedAt: null,
});
const linked = { id: LINK_ID, relation: 'related', task: { id: OTHER_TASK.id, ref: 'TASK-2', title: 'Other', listId: TASK.listId, statusId: TASK.statusId, statusGroup: 'active' } };

const CASES: Readonly<Record<string, WriteCase>> = {
  update_task: {
    method: 'updateTask',
    args: { taskId: TASK.id, expectedRevision: 3, changes: { priority: 'high' }, idempotencyKey: 's-1' },
    target: { taskId: TASK.id, expectedRevision: 3, changes: { priority: 'high' } },
    refs: null,
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, spawnedRef: null },
  },
  add_comment: {
    method: 'addAgentComment',
    args: { taskId: TASK.id, bodyMd: 'Text.', idempotencyKey: 's-2' },
    target: TASK.id,
    refs: [TASK.id],
    resource: 'task',
    response: comment,
  },
  append_to_doc: {
    method: 'appendToDoc',
    args: { doc: 'DOC-7', contentMd: 'More.', idempotencyKey: 's-3' },
    target: 'DOC-7',
    refs: null,
    resource: 'doc',
    response: AppendToDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued' }),
  },
  edit_doc: {
    method: 'editDoc',
    args: { doc: 'DOC-7', edits: [{ oldText: 'old', newText: 'new' }], idempotencyKey: 's-18' },
    target: 'DOC-7',
    refs: null,
    resource: 'doc',
    response: EditDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', operationId: OPERATION_ID, status: 'queued' }),
  },
  set_task_tags: {
    method: 'agentSetTaskTags',
    args: { ref: 'TASK-1', expectedRevision: 3, add: ['Plan'], idempotencyKey: 's-4' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, tags: [] },
  },
  set_task_fields: {
    method: 'agentSetTaskFields',
    args: { ref: 'TASK-1', expectedRevision: 3, values: [{ fieldId: LINK_ID, value: 'x' }], idempotencyKey: 's-5' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, fields: {} },
  },
  update_checklist: {
    method: 'agentUpdateChecklist',
    args: { ref: 'TASK-1', expectedRevision: 3, ops: [{ op: 'create_checklist', name: 'Plan' }], idempotencyKey: 's-6' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, results: [{ op: 'create_checklist', checklistId: LINK_ID, itemId: null, changed: true }] },
  },
  set_task_parent: {
    method: 'agentSetTaskParent',
    args: { ref: 'TASK-1', expectedRevision: 3, parentRef: 'TASK-2', idempotencyKey: 's-7' },
    target: TASK.id,
    refs: ['TASK-1', 'TASK-2'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', revision: 4, parentTaskId: OTHER_TASK.id, parentRef: 'TASK-2' },
  },
  link_tasks: {
    method: 'agentLinkTasks',
    args: { ref: 'TASK-1', otherRef: 'TASK-2', kind: 'related', idempotencyKey: 's-8' },
    target: TASK.id,
    refs: ['TASK-1', 'TASK-2'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', link: linked },
  },
  unlink_tasks: {
    method: 'agentUnlinkTasks',
    args: { ref: 'TASK-1', linkId: LINK_ID, idempotencyKey: 's-9' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', linkId: LINK_ID },
  },
  set_task_recurrence: {
    method: 'agentSetTaskRecurrence',
    args: { ref: 'TASK-1', recurrence: null, idempotencyKey: 's-10' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', recurrence: null },
  },
  add_reminder: {
    method: 'agentAddReminder',
    args: { ref: 'TASK-1', trigger: AT, idempotencyKey: 's-11' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', reminder: { id: REMINDER_ID, trigger: AT, fireAt: null, state: 'scheduled' } },
  },
  remove_reminder: {
    method: 'agentRemoveReminder',
    args: { ref: 'TASK-1', reminderId: REMINDER_ID, idempotencyKey: 's-12' },
    target: TASK.id,
    refs: ['TASK-1'],
    resource: 'task',
    response: { id: TASK.id, ref: 'TASK-1', reminderId: REMINDER_ID },
  },
  propose_plan: {
    method: 'proposePlan',
    args: { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1), planTaskId(2)], idempotencyKey: 's-13' },
    target: { kind: 'archive', title: 'Plan', taskIds: [planTaskId(1), planTaskId(2)] },
    refs: null,
    resource: 'task',
    response: planOutput(),
  },
  rename_space: {
    method: 'agentRenameSpace',
    args: { id: SPACE_ID, name: 'New', idempotencyKey: 's-14' },
    target: SPACE_ID,
    refs: null,
    resource: 'space',
    response: { id: SPACE_ID, name: 'New' },
  },
  rename_folder: {
    method: 'agentRenameFolder',
    args: { id: FOLDER_ID, name: 'New', idempotencyKey: 's-15' },
    target: FOLDER_ID,
    refs: null,
    resource: 'folder',
    response: { id: FOLDER_ID, spaceId: SPACE_ID, name: 'New' },
  },
  rename_list: {
    method: 'agentRenameList',
    args: { id: LIST_IN_FOLDER_ID, name: 'New', idempotencyKey: 's-16' },
    target: LIST_IN_FOLDER_ID,
    refs: null,
    resource: 'list',
    response: { id: LIST_IN_FOLDER_ID, spaceId: SPACE_ID, folderId: FOLDER_ID, name: 'New' },
  },
  rename_doc: {
    method: 'agentRenameDoc',
    args: { doc: DOC_ID, title: 'New', idempotencyKey: 's-17' },
    target: DOC_ID,
    refs: null,
    resource: 'doc',
    response: { id: DOC_ID, ref: 'DOC-7', title: 'New', revision: 4 },
  },
};

const NAMES = Object.keys(CASES);

interface Recorded {
  readonly writes: unknown[][];
  readonly resolved: (readonly string[])[];
  readonly reads: string[];
}

function coreFor(name: string, outcome: () => Promise<unknown>): { core: Partial<Core>; recorded: Recorded } {
  const spec = CASES[name];
  if (spec === undefined) throw new Error(`no case for ${name}`);
  const recorded: Recorded = { writes: [], resolved: [], reads: [] };
  const core: Partial<Core> = {
    authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : null),
    resolveTaskRefs: resolvingRefs([TASK, OTHER_TASK], recorded.resolved),
    ...Object.fromEntries(
      READS.map((read) => [
        read,
        () => {
          recorded.reads.push(read);
          return Promise.reject(new Error(`MCP should not read ${read} before a write`));
        },
      ]),
    ),
    [spec.method]: (...args: unknown[]) => {
      recorded.writes.push(args);
      return outcome();
    },
  };
  return { core, recorded };
}

function expectedCall(name: string, traceId: unknown): unknown[] {
  const spec = CASES[name];
  if (spec === undefined) throw new Error(`no case for ${name}`);
  const ctx = { ...sessionless, traceId };
  const key = spec.args['idempotencyKey'];
  if (name === 'update_task' || name === 'propose_plan') return [ctx, spec.target, key, T0];
  return [ctx, spec.target, expect.anything(), key, T0];
}

describe('[mcp:writes-scope-in-core] the writes leave the token scope to the core', () => {
  it.each(NAMES)('[mcp:writes-scope-in-core] %s: calls the core write once (and the ref read when it takes refs), reads nothing else, and answers with the trace_id', async (name) => {
    const spec = CASES[name];
    const { core, recorded } = coreFor(name, () => Promise.resolve({ response: spec?.response, replayed: false }));
    const { app } = createTestMcp({ core });

    const result = await callTool(app, name, spec?.args ?? {});

    expect(result.isError, JSON.stringify(result.structuredContent)).toBeUndefined();
    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(recorded.writes).toEqual([expectedCall(name, traceId)]);
    expect(recorded.resolved).toEqual(spec?.refs === null || spec === undefined ? [] : [spec.refs]);
    expect(recorded.reads).toEqual([]);
  });

  it.each(NAMES)('[mcp:writes-scope-in-core] %s: the not_found the core write gives (a target outside the token root) comes out as it came, with the trace_id', async (name) => {
    const spec = CASES[name];
    const { core, recorded } = coreFor(name, () => Promise.reject(new DomainFailure(notFound(spec?.resource ?? 'task'))));
    const { app } = createTestMcp({ core });

    const error = errorOf(await callTool(app, name, spec?.args ?? {}));

    expect(error).toMatchObject({ code: 'not_found', details: { resource: spec?.resource } });
    expect(error.traceId).toMatch(TRACE_ID);
    expect(recorded.writes).toHaveLength(1);
    expect(recorded.reads).toEqual([]);
  });

  it.each(NAMES)('[mcp:writes-scope-in-core] %s: the forbidden the core write gives (a "Local only" space, the destination) comes out as it came, with the trace_id', async (name) => {
    const spec = CASES[name];
    const { core, recorded } = coreFor(name, () => Promise.reject(new DomainFailure(forbidden())));
    const { app } = createTestMcp({ core });

    const error = errorOf(await callTool(app, name, spec?.args ?? {}));

    expect(error).toMatchObject({ code: 'forbidden' });
    expect(error.traceId).toMatch(TRACE_ID);
    expect(recorded.writes).toHaveLength(1);
    expect(recorded.reads).toEqual([]);
  });

  it('[mcp:writes-scope-in-core] a ref the core does not resolve (outside the token root) is its not_found, and the write is not called', async () => {
    const { core, recorded } = coreFor('set_task_parent', () => Promise.reject(new Error('should not write')));
    const { app } = createTestMcp({ core: { ...core, resolveTaskRefs: resolvingRefs([TASK], recorded.resolved) } });

    const error = errorOf(await callTool(app, 'set_task_parent', CASES['set_task_parent']?.args ?? {}));

    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(recorded.resolved).toEqual([['TASK-1', 'TASK-2']]);
    expect(recorded.writes).toEqual([]);
  });

  it('[mcp:writes-scope-in-core] add_comment: a core answer short of the task the comment was written on (read for the ref of the text) is the not_found of a task that does not exist', async () => {
    const { core, recorded } = coreFor('add_comment', () => Promise.resolve({ response: comment, replayed: false }));
    const { app } = createTestMcp({ core: { ...core, resolveTaskRefs: () => Promise.resolve([]) } });

    const error = errorOf(await callTool(app, 'add_comment', CASES['add_comment']?.args ?? {}));

    expect(error).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    expect(recorded.writes).toHaveLength(1);
  });
});
