import { AgentMoveDocResponse, CommentId } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { AGENT_ACTOR_ID, DOC_ID, FOLDER_ID, MCP_TOKEN_ID, planOutput, planTaskId, resolvingRefs, TASK, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, T0 } from '../test-kit/harness.ts';

const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };
const OTHER_DOC_ID = '019a0000-0000-7000-8000-000000006002';

describe('[mcp:writes-by-ref] the tools that take a task or a doc by id or by ref', () => {
  it('[mcp:writes-by-ref] update_task gives the core the ref as it came, without resolving it first', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        updateTask: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 2, spawnedRef: null }, replayed: false });
        },
      },
    });

    const result = await callTool(app, 'update_task', { taskId: 'TASK-7', expectedRevision: 1, changes: { priority: 'high' }, idempotencyKey: 'k-update' });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([[{ ...sessionless, traceId: result.structuredContent?.['trace_id'] }, { taskId: 'TASK-7', expectedRevision: 1, changes: { priority: 'high' } }, 'k-update', T0]]);
    expect(result.structuredContent).toMatchObject({ id: TASK.id, ref: 'TASK-7', revision: 2, replayed: false });
  });

  it('[mcp:writes-by-ref] update_task gives the core the id as it came, and a malformed one is validation at taskId', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        updateTask: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-7', revision: 2, spawnedRef: null }, replayed: false });
        },
      },
    });
    await callTool(app, 'update_task', { taskId: TASK.id, expectedRevision: 1, changes: { priority: 'high' }, idempotencyKey: 'k-update-id' });
    expect(calls).toEqual([[expect.anything(), { taskId: TASK.id, expectedRevision: 1, changes: { priority: 'high' } }, 'k-update-id', T0]]);

    for (const taskId of ['TASK-0', 'task-7', 'TASK-', 'DOC-7', '']) {
      const refused = await callTool(app, 'update_task', { taskId, expectedRevision: 1, changes: { priority: 'high' }, idempotencyKey: 'k-bad' });
      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'taskId'] }] } });
    }
    expect(calls).toHaveLength(1);
  });

  it('[mcp:writes-by-ref] create_task gives the core the parent as a ref, without resolving it first', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createTask: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: { id: TASK.id, ref: 'TASK-9', revision: 1 }, replayed: false });
        },
      },
    });

    const result = await callTool(app, 'create_task', { listId: TASK.listId, title: 'Subtask', parentTaskId: 'TASK-7', idempotencyKey: 'k-create' });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([[expect.anything(), { listId: TASK.listId, title: 'Subtask', parentTaskId: 'TASK-7' }, 'k-create', T0]]);
    const refused = await callTool(app, 'create_task', { listId: TASK.listId, title: 'Subtask', parentTaskId: 'TASK-07', idempotencyKey: 'k-create-2' });
    expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'parentTaskId'] }] } });
    expect(calls).toHaveLength(1);
  });

  it('[mcp:writes-by-ref] propose_plan gives the core the list of ids and refs mixed, in the order sent', async () => {
    const calls: unknown[] = [];
    const proposed = planOutput({ kind: 'archive', count: 3 });
    const { app } = createTestMcp({
      core: {
        proposePlan: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: proposed, replayed: false });
        },
      },
    });
    const taskIds = ['TASK-3', planTaskId(2), 'TASK-1'];

    const result = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Archive', taskIds, idempotencyKey: 'k-plan' });

    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([[expect.anything(), { kind: 'archive', title: 'Archive', taskIds }, 'k-plan', T0]]);
    const refused = await callTool(app, 'propose_plan', { kind: 'archive', title: 'Archive', taskIds: ['TASK-3', 'TASK-x'], idempotencyKey: 'k-plan-2' });
    expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'taskIds', '1'] }] } });
    expect(calls).toHaveLength(1);
  });

  it('[mcp:writes-by-ref] move_doc gives the core the neighbors as refs (and an id), as they came', async () => {
    const calls: unknown[] = [];
    const moved = AgentMoveDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', location: { kind: 'folder', id: FOLDER_ID }, changed: true });
    const core: Partial<Core> = {
      agentMoveDoc: (...args) => {
        calls.push(args);
        return Promise.resolve({ response: moved, replayed: false });
      },
    };
    const { app } = createTestMcp({ core });

    const both = await callTool(app, 'move_doc', { doc: 'DOC-7', location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: 'DOC-8', afterDocId: 'DOC-9', idempotencyKey: 'k-move' });
    const mixed = await callTool(app, 'move_doc', { doc: DOC_ID, location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: OTHER_DOC_ID, idempotencyKey: 'k-move-2' });

    expect(both.isError).toBeUndefined();
    expect(mixed.isError).toBeUndefined();
    expect(calls).toEqual([
      [expect.anything(), 'DOC-7', { location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: 'DOC-8', afterDocId: 'DOC-9' }, 'k-move', T0],
      [expect.anything(), DOC_ID, { location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: OTHER_DOC_ID }, 'k-move-2', T0],
    ]);
    const refused = await callTool(app, 'move_doc', { doc: 'DOC-7', location: { kind: 'folder', id: FOLDER_ID }, beforeDocId: 'TASK-1', idempotencyKey: 'k-move-3' });
    expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'beforeDocId'] }] } });
    expect(calls).toHaveLength(2);
  });

  it('[mcp:writes-by-ref] add_comment gives the core the task as it came, and reads the ref for the text only after the write, by the id of the task written on', async () => {
    const resolved: (readonly string[])[] = [];
    const writes: unknown[] = [];
    const commentId = CommentId.parse('019a0000-0000-7000-8000-000000005001');
    const { app } = createTestMcp({
      core: {
        resolveTaskRefs: resolvingRefs([TASK], resolved),
        addAgentComment: (_ctx, taskId, body, key) => {
          writes.push([taskId, body, key]);
          return Promise.resolve({
            response: { id: commentId, taskId: TASK.id, author: { id: AGENT_ACTOR_ID, kind: 'agent', name: 'Agent' }, session: null, bodyMd: 'Oi', createdAt: '2026-11-15T12:00:00.000Z', editedAt: null },
            replayed: false,
          });
        },
      },
    });

    const byRef = await callTool(app, 'add_comment', { taskId: TASK.ref, bodyMd: 'Oi', idempotencyKey: 'k-comment-1' });
    const byId = await callTool(app, 'add_comment', { taskId: TASK.id, bodyMd: 'Oi', idempotencyKey: 'k-comment-2' });

    expect(byRef.isError).toBeUndefined();
    expect(byId.isError).toBeUndefined();
    expect(writes).toEqual([
      [TASK.ref, { bodyMd: 'Oi' }, 'k-comment-1'],
      [TASK.id, { bodyMd: 'Oi' }, 'k-comment-2'],
    ]);
    expect(resolved).toEqual([[TASK.id], [TASK.id]]);
    const refused = await callTool(app, 'add_comment', { taskId: 'TASK-0', bodyMd: 'Oi', idempotencyKey: 'k-comment-3' });
    expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'taskId'] }] } });
  });
});
