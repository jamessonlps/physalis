import { notFound, validation, type ExecutionContextInput, type TaskOutput } from '@physalis/contracts';
import { SPAN_NAMES } from '@physalis/telemetry';
import {
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  deleteTask,
  domainErrorOf,
  issueConnection,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const READ_SPANS = new Set<string>([SPAN_NAMES.commentList, SPAN_NAMES.taskSubtasks, SPAN_NAMES.taskActivity, SPAN_NAMES.taskRead]);

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let acquired = 0;
let task: TaskOutput;
let other: TaskOutput;
let archived: TaskOutput;
let deleted: TaskOutput;
let foreign: TaskOutput;
let outOfRoot: ExecutionContextInput;

const key = () => randomUUID();

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  testDb.pool.on('acquire', () => {
    acquired += 1;
  });
  core = createCore(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Readings by ref workspace');
  const create = (title: string, extra: { parentTaskId?: string } = {}) =>
    createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...extra });
  task = await create('With content');
  other = await create('Other');
  await create('Subtask 1', { parentTaskId: task.id });
  await create('Subtask 2', { parentTaskId: task.id });
  for (const body of ['One', 'Two', 'Three']) await core.addComment(fx.ctx, task.id, { bodyMd: body }, key());
  await core.addComment(fx.ctx, other.id, { bodyMd: 'From another' }, key());
  await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'With content 2' } }, key());
  archived = await create('Archived one');
  await archiveTask(testDb.db, archived.id);
  deleted = await create('Deleted one');
  await deleteTask(testDb.db, deleted.id);

  const elsewhere = await createCoreFixture(testDb.db, 'Another workspace');
  for (let n = 0; n < 12; n += 1) foreign = await createTaskViaCore(testDb.db, { workspaceId: elsewhere.workspaceId, actorId: elsewhere.actorId, listId: elsewhere.listId, title: `Unrelated ${String(n)}` });

  const rootList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Connection place' })).list.id;
  const { connection } = await issueConnection(core, fx.ctx, { name: 'Reading outside the place', scopes: [], places: [{ kind: 'list', id: rootList }] });
  outOfRoot = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

const READS: readonly [string, (ctx: ExecutionContextInput, locator: string) => Promise<unknown>][] = [
  ['listComments', (ctx, locator) => core.listComments(ctx, locator, { limit: 2 })],
  ['listSubtasks', (ctx, locator) => core.listSubtasks(ctx, locator)],
  ['listTaskActivity', (ctx, locator) => core.listTaskActivity(ctx, locator, { limit: 2 })],
];

describe('[core:task-idorref-reads] comments, subtasks and history by the id or by the ref', () => {
  it('[core:task-idorref-reads] by the ref, in any case, each read gives what it gives by the id, in one transaction and one span', async () => {
    for (const [name, read] of READS) {
      const byId = await read(fx.ctx, task.id);
      expect(byId, name).not.toEqual({ items: [], nextCursor: null });
      for (const locator of [task.ref, task.ref.toLowerCase()]) {
        exporter.reset();
        const before = acquired;
        expect(await read(fx.ctx, locator), `${name} ${locator}`).toEqual(byId);
        expect(acquired - before, `${name} ${locator}`).toBe(1);
        expect(exporter.getFinishedSpans().map((span) => span.name).filter((span) => READ_SPANS.has(span)), name).toHaveLength(1);
      }
    }
  });

  it('[core:task-idorref-reads] a ref that does not exist, deleted, of another workspace, outside the token root or archived gives the error the id gives', async () => {
    const pairs: readonly [string, ExecutionContextInput, string, string][] = [
      ['does not exist', fx.ctx, 'TASK-9999', randomUUID()],
      ['deleted', fx.ctx, deleted.ref, deleted.id],
      ['another workspace', fx.ctx, foreign.ref, foreign.id],
      ['outside the token root', outOfRoot, task.ref, task.id],
      ['archived', fx.ctx, archived.ref, archived.id],
    ];
    for (const [name, read] of READS) {
      for (const [what, ctx, ref, id] of pairs) {
        const byRef = await domainErrorOf(read(ctx, ref));
        expect(byRef, `${name} ${what}`).toEqual(await domainErrorOf(read(ctx, id)));
        expect(byRef, `${name} ${what}`).toEqual(notFound('task'));
      }
    }
  });

  it('[core:task-idorref-reads] text that is neither an id nor a ref is invalid_locator on task', async () => {
    for (const [name, read] of READS) {
      for (const text of ['not-an-id', 'DOC-1', '']) {
        expect(await domainErrorOf(read(fx.ctx, text)), `${name} ${text}`).toEqual(validation([{ path: ['task'], code: 'invalid_locator' }]));
      }
    }
  });
});

describe('[core:task-idorref-cursor] the cursor of the paged reads is bound to the resolved id', () => {
  it('[core:task-idorref-cursor] a comments cursor given by a call by ref is valid by id, and the other way round', async () => {
    const all = (await core.listComments(fx.ctx, task.id, {})).items;
    const firstByRef = await core.listComments(fx.ctx, task.ref, { limit: 1 });
    const secondById = await core.listComments(fx.ctx, task.id, { limit: 1, cursor: firstByRef.nextCursor ?? '' });
    const thirdByRef = await core.listComments(fx.ctx, task.ref.toLowerCase(), { limit: 1, cursor: secondById.nextCursor ?? '' });

    expect([...firstByRef.items, ...secondById.items, ...thirdByRef.items]).toEqual(all);
    expect(all).toHaveLength(3);
    expect(thirdByRef.nextCursor).toBeNull();
  });

  it('[core:task-idorref-cursor] a history cursor given by a call by ref is valid by id, and the other way round', async () => {
    const all = (await core.listTaskActivity(fx.ctx, task.id, {})).items;
    const firstById = await core.listTaskActivity(fx.ctx, task.id, { limit: 2 });
    const restByRef = await core.listTaskActivity(fx.ctx, task.ref, { limit: 100, cursor: firstById.nextCursor ?? '' });
    const firstByRef = await core.listTaskActivity(fx.ctx, task.ref, { limit: 2 });
    const restById = await core.listTaskActivity(fx.ctx, task.id, { limit: 100, cursor: firstByRef.nextCursor ?? '' });

    expect([...firstById.items, ...restByRef.items]).toEqual(all);
    expect([...firstByRef.items, ...restById.items]).toEqual(all);
    expect(all.length).toBeGreaterThan(2);
  });

  it('[core:task-idorref-cursor] the cursor of another task is still invalid, by id and by ref', async () => {
    const commentsCursor = (await core.listComments(fx.ctx, task.id, { limit: 1 })).nextCursor ?? '';
    const historyCursor = (await core.listTaskActivity(fx.ctx, task.id, { limit: 1 })).nextCursor ?? '';
    const mismatch = validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);

    for (const locator of [other.id, other.ref]) {
      expect(await domainErrorOf(core.listComments(fx.ctx, locator, { cursor: commentsCursor })), locator).toEqual(mismatch);
      expect(await domainErrorOf(core.listTaskActivity(fx.ctx, locator, { cursor: historyCursor })), locator).toEqual(mismatch);
    }
  });

  it('[core:task-idorref-cursor] a bad cursor on a task that does not exist gives the not_found', async () => {
    for (const locator of ['TASK-9999', randomUUID(), deleted.ref]) {
      expect(await domainErrorOf(core.listComments(fx.ctx, locator, { cursor: 'anything-at-all' })), locator).toEqual(notFound('task'));
      expect(await domainErrorOf(core.listTaskActivity(fx.ctx, locator, { cursor: 'anything-at-all' })), locator).toEqual(notFound('task'));
    }
    expect(await domainErrorOf(core.listComments(fx.ctx, task.ref, { cursor: 'anything-at-all' }))).toEqual(validation([{ path: ['cursor'], code: 'invalid_cursor' }]));
  });
});
