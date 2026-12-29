import { Comment, DeleteCommentResponse, ErrorResponse, ListCommentsOutput, ListTaskActivityOutput, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, createTaskViaCore, createUserActor, grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));
const SECRET = 'confidential-text-of-comment-end-to-end';

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let logs: ReturnType<typeof memoryLogger>;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  logs = memoryLogger();
  const app = createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: logs.logger });
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function newTask(title: string) {
  const list = aurora.lists[0];
  if (list === undefined) throw new Error('seed without a list');
  return createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title });
}

describe('[api:comments-lifecycle] comments over HTTP, against the real core', () => {
  it('[api:comments-lifecycle] comment, read, edit, delete and repeat the key, without changing the revision of the task and without the text in any log line', async () => {
    const task = await newTask('Task of the comments');
    const url = `${base()}/tasks/${task.ref}/comments`;

    const created = await api.post(url, 'cycle-1', { bodyMd: `${SECRET} **one**` });
    expect(created.status).toBe(201);
    const first = Comment.parse(await created.json());
    expect(first).toMatchObject({ taskId: task.id, bodyMd: `${SECRET} **one**`, session: null, editedAt: null });
    expect(first.author.id).toBe(aurora.userActorId);
    const replay = await api.post(url, 'cycle-1', { bodyMd: `${SECRET} **one**` });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Comment.parse(await replay.json())).toEqual(first);
    const second = Comment.parse(await (await api.post(`${base()}/tasks/${task.id}/comments`, 'cycle-2', { bodyMd: `${SECRET} two` })).json());

    const listed = ListCommentsOutput.parse(await (await api.get(url)).json());
    expect(listed.items.map((item) => item.id)).toEqual([first.id, second.id]);
    const page = ListCommentsOutput.parse(await (await api.get(`${url}?limit=1`)).json());
    expect(page.items.map((item) => item.id)).toEqual([first.id]);
    const rest = ListCommentsOutput.parse(await (await api.get(`${url}?limit=1&cursor=${page.nextCursor ?? ''}`)).json());
    expect(rest).toEqual({ items: [second], nextCursor: null });

    const edited = await api.patch(`${url}/${first.id}`, 'cycle-3', { bodyMd: `${SECRET} edited` });
    expect(edited.status).toBe(200);
    expect(Comment.parse(await edited.json())).toMatchObject({ id: first.id, bodyMd: `${SECRET} edited`, createdAt: first.createdAt });
    expect(Comment.parse(await (await api.patch(`${url}/${first.id}`, 'cycle-3', { bodyMd: `${SECRET} edited` })).json()).editedAt).not.toBeNull();
    const again = await api.patch(`${url}/${first.id}`, 'cycle-3', { bodyMd: `${SECRET} edited` });
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');

    const deleted = await api.delete(`${url}/${second.id}`, 'cycle-4');
    expect(deleted.status).toBe(200);
    expect(DeleteCommentResponse.parse(await deleted.json())).toEqual({ id: second.id });
    expect((await api.delete(`${url}/${second.id}`, 'cycle-4')).headers.get('Idempotency-Replayed')).toBe('true');
    expect(ListCommentsOutput.parse(await (await api.get(url)).json()).items.map((item) => item.id)).toEqual([first.id]);

    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).revision).toBe(task.revision);
    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.map((entry) => entry.operation).filter((operation) => operation.endsWith('_comment'))).toEqual(['add_comment', 'add_comment', 'edit_comment', 'delete_comment']);
    expect(JSON.stringify(history)).not.toContain('confidential');
    expect(logs.lines.length).toBeGreaterThan(0);
    expect(logs.text()).not.toContain('confidential');
  });

  it('[api:comments-lifecycle] the errors: blank text 422, archived task 422, deleted comment or one from another task 404, key used by another request 409, no key 422', async () => {
    const task = await newTask('Task of errors');
    const other = await newTask('Another task of the errors');
    const url = `${base()}/tasks/${task.id}/comments`;
    const mine = Comment.parse(await (await api.post(url, 'error-1', { bodyMd: 'mine' })).json());

    const blank = await api.post(url, 'error-2', { bodyMd: '   ' });
    const clash = await api.post(url, 'error-1', { bodyMd: 'other text' });
    const elsewhere = await api.patch(`${base()}/tasks/${other.id}/comments/${mine.id}`, 'error-3', { bodyMd: 'x' });
    await api.delete(`${url}/${mine.id}`, 'error-4');
    const gone = await api.patch(`${url}/${mine.id}`, 'error-5', { bodyMd: 'x' });
    const noKey = await api.post(url, undefined, { bodyMd: 'no key' });
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [task.id]);
    const archived = await api.post(url, 'error-6', { bodyMd: 'on the archived one' });
    const readArchived = await api.get(url);

    expect(blank.status).toBe(422);
    expect((await errorOf(blank)).details?.issues?.[0]?.path).toEqual(['body', 'bodyMd']);
    expect(clash.status).toBe(409);
    expect((await errorOf(elsewhere)).details).toEqual({ resource: 'comment' });
    expect(elsewhere.status).toBe(404);
    expect(gone.status).toBe(404);
    expect(noKey.status).toBe(422);
    expect((await errorOf(archived)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(readArchived.status).toBe(404);
    expect(logs.text()).not.toContain('on the archived one');
  });

  it('[api:comments-lifecycle] only the author edits and deletes: a comment of another person gets 403; the agent (MCP token) does not open the API, and the core refuses its writes', async () => {
    const task = await newTask('Task of the author');
    const other = await createUserActor(testDb.db, { workspaceId: aurora.id });
    const core = createCore(testDb.db);
    const theirs = (await core.addComment({ workspaceId: aurora.id, actorId: other.actor.id }, task.id, { bodyMd: 'from another person' }, 'author-1')).response;
    const url = `${base()}/tasks/${task.id}/comments/${theirs.id}`;

    const edit = await api.patch(url, 'author-2', { bodyMd: 'invaded' });
    const remove = await api.delete(url, 'author-3');

    expect([edit.status, remove.status]).toEqual([403, 403]);
    expect((await core.listComments({ workspaceId: aurora.id, actorId: aurora.userActorId }, task.id, {})).items.map((item) => item.bodyMd)).toEqual(['from another person']);

    const fx = await createCoreFixture(testDb.db, 'Workspace of the comments from the agent');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const fxTask = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Of the agent' });
    const asAgent = createClient(createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: logs.logger }), grant.token);
    expect((await asAgent.post(`/workspaces/${fx.workspaceId}/tasks/${fxTask.id}/comments`, 'agent-1', { bodyMd: 'from the agent' })).status).toBe(401);
    await expect(core.addComment({ ...fx.ctx, actorId: fx.agentActorId }, fxTask.id, { bodyMd: 'from the agent' }, 'agent-2')).rejects.toMatchObject({ error: { kind: 'forbidden' } });
  });
});
