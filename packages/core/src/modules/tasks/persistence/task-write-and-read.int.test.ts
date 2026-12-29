import { conflict, notFound, type DomainError, type ExecutionContextInput } from '@physalis/contracts';
import { idempotencyKeys } from '@physalis/db';
import { createCoreFixture, deleteTask, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure, requestHash } from '../../../shared/domain/index.ts';
import { normalizeCreateTaskInput } from '../domain/create-task.ts';
import { normalizeUpdateTaskInput } from '../domain/update-task.ts';
import { createTaskAndRead, createTaskOutcome } from './create-task.ts';
import { getTask } from './read-task.ts';
import { setTaskRecurrenceOutcome } from './task-recurrence.ts';
import { updateTaskAndRead, updateTaskOutcome } from './update-task.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const CORE_SPANS = new Set(['task.create', 'task.update', 'task.read']);

let testDb: TestDb;
let fx: CoreFixture;
let acquired = 0;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  testDb.pool.on('acquire', () => {
    acquired += 1;
  });
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the write that returns the task');
});

const key = () => randomUUID();

async function counted<T>(call: () => Promise<T>): Promise<{ result: T; spans: string[]; checkouts: number }> {
  exporter.reset();
  const before = acquired;
  const result = await call();
  const spans = exporter.getFinishedSpans().map((span) => span.name).filter((name) => CORE_SPANS.has(name));
  return { result, spans, checkouts: acquired - before };
}

async function failureOf(run: () => Promise<unknown>): Promise<DomainError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function agentContext(): Promise<ExecutionContextInput> {
  return (await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).ctx;
}

async function storedKey(ctx: ExecutionContextInput, operation: string, idempotencyKey: string) {
  const [row] = await testDb.db
    .select({ requestHash: idempotencyKeys.requestHash, response: idempotencyKeys.response })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, ctx.workspaceId), eq(idempotencyKeys.actorId, ctx.actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, idempotencyKey)));
  return row;
}

describe('[core:task-write-and-read] the HTTP API create and update give back the task read in the write transaction', () => {
  it('[core:task-write-and-read] (a) the created and the updated task are equal, field by field, to getTask right after, for a person and for an agent, in one transaction', async () => {
    await createTaskOutcome(testDb.db, fx.ctx, { listId: fx.listId, title: 'Warm-up' }, key());
    for (const ctx of [fx.ctx, await agentContext()]) {
      const created = await counted(() => createTaskAndRead(testDb.db, ctx, { listId: fx.listId, title: '  Review contract  ', priority: 'high', dueDate: '2099-03-01' }, key()));
      expect(created.result.replayed).toBe(false);
      expect(created.result.task).toEqual(await getTask(testDb.db, ctx, created.result.task.id));
      expect(created.result.task).toMatchObject({ title: 'Review contract', revision: 1, updatedByActorId: ctx.actorId });
      expect(created.spans).toEqual(['task.create']);
      expect(created.checkouts).toBe(1);

      const changes = { title: 'Review contract signed', descriptionMd: 'With attachment', statusId: fx.statusIds.active };
      const updated = await counted(() => updateTaskAndRead(testDb.db, ctx, { taskId: created.result.task.id, expectedRevision: 1, changes }, key()));
      expect(updated.result).toMatchObject({ replayed: false, spawnedRef: null });
      expect(updated.result.task).toEqual(await getTask(testDb.db, ctx, created.result.task.id));
      expect(updated.result.task).toMatchObject({ ...changes, revision: 2, updatedByActorId: ctx.actorId });
      expect(updated.result.task.updatedAt).not.toBe(created.result.task.updatedAt);
      expect(updated.spans).toEqual(['task.update']);
      expect(updated.checkouts).toBe(1);
    }
  });

  it('[core:task-write-and-read] (b) an update without an actual change keeps the revision and gives the task as it is; closing a recurring task gives the spawnedRef and the task read after the effect', async () => {
    const { task } = await createTaskAndRead(testDb.db, fx.ctx, { listId: fx.listId, title: 'No change', dueDate: '2099-03-02' }, key());
    const agent = await agentContext();
    const byAgent = await updateTaskAndRead(testDb.db, agent, { taskId: task.id, expectedRevision: 1, changes: { title: 'Changed by the agent' } }, key());
    const same = await updateTaskAndRead(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { title: 'Changed by the agent' } }, key());
    expect(same).toEqual({ task: byAgent.task, spawnedRef: null, replayed: false });
    expect(same.task).toMatchObject({ revision: 2, updatedByActorId: fx.agentActorId });
    expect(same.task).toEqual(await getTask(testDb.db, fx.ctx, task.id));

    await setTaskRecurrenceOutcome(testDb.db, fx.ctx, task.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key());
    const closed = await updateTaskAndRead(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { statusId: fx.statusIds.closed } }, key());
    expect(closed.spawnedRef).not.toBeNull();
    expect(closed.task).toEqual(await getTask(testDb.db, fx.ctx, task.id));
    expect(closed.task).toMatchObject({ statusId: fx.statusIds.closed, revision: 3, updatedByActorId: fx.actorId });
    const next = await getTask(testDb.db, fx.ctx, closed.spawnedRef ?? '');
    expect(next).toMatchObject({ title: 'Changed by the agent', dueDate: '2099-03-03', statusId: fx.statusIds.notStarted });
  });

  it('[core:task-write-and-read] (c) a wrong expected revision is the same conflict as updateTask, writes nothing and leaves the key free', async () => {
    const { task } = await createTaskAndRead(testDb.db, fx.ctx, { listId: fx.listId, title: 'Review wrong' }, key());
    const input = { taskId: task.id, expectedRevision: 7, changes: { title: 'Never' } };
    const reused = key();

    const fromRead = await failureOf(() => updateTaskAndRead(testDb.db, fx.ctx, input, reused));
    const fromCompact = await failureOf(() => updateTaskOutcome(testDb.db, fx.ctx, input, key()));

    expect(fromRead).toEqual(conflict('revision'));
    expect(fromRead).toEqual(fromCompact);
    expect(await getTask(testDb.db, fx.ctx, task.id)).toEqual(task);
    expect(await storedKey(fx.ctx, 'update_task', reused)).toBeUndefined();
    const retried = await updateTaskAndRead(testDb.db, fx.ctx, { ...input, expectedRevision: 1 }, reused);
    expect(retried).toMatchObject({ replayed: false, task: { title: 'Never', revision: 2 } });
  });

  it('[core:task-write-and-read] (d) the repeat gives replayed and the task read now, with a revision written since; a deleted task is not_found', async () => {
    const input = { listId: fx.listId, title: 'Repeated' };
    const createKey = key();
    const first = await createTaskAndRead(testDb.db, fx.ctx, input, createKey);
    const updateKey = key();
    const updateInput = { taskId: first.task.id, expectedRevision: 1, changes: { priority: 'urgent' as const } };
    await updateTaskAndRead(testDb.db, fx.ctx, updateInput, updateKey);
    await updateTaskOutcome(testDb.db, fx.ctx, { taskId: first.task.id, expectedRevision: 2, changes: { title: 'Repeated and changed' } }, key());
    const now = await getTask(testDb.db, fx.ctx, first.task.id);

    const createAgain = await counted(() => createTaskAndRead(testDb.db, fx.ctx, input, createKey));
    expect(createAgain.result).toEqual({ task: now, replayed: true });
    expect(createAgain.spans).toEqual(['task.create', 'task.read']);
    expect(createAgain.checkouts).toBe(2);
    const updateAgain = await updateTaskAndRead(testDb.db, fx.ctx, updateInput, updateKey);
    expect(updateAgain).toEqual({ task: now, spawnedRef: null, replayed: true });
    expect(now).toMatchObject({ title: 'Repeated and changed', revision: 3 });

    await deleteTask(testDb.db, first.task.id);
    expect(await failureOf(() => createTaskAndRead(testDb.db, fx.ctx, input, createKey))).toEqual(notFound('task'));
    expect(await failureOf(() => updateTaskAndRead(testDb.db, fx.ctx, updateInput, updateKey))).toEqual(notFound('task'));
  });

  it('[core:task-write-and-read] (d) the repeat of the same source, under a new key, gives replayed and the task that already exists', async () => {
    const source = { system: 'obsidian' as const, account: 'Vault', externalId: 'notes/plan.md' };
    const first = await createTaskAndRead(testDb.db, fx.ctx, { listId: fx.listId, title: 'Plan', source }, key());
    const again = await createTaskAndRead(testDb.db, fx.ctx, { listId: fx.listId, title: 'Plan', source }, key());

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ task: first.task, replayed: true });
  });

  it('[core:task-write-and-read] (e) another request under the same key is conflict idempotency, and the stored key row is the one of createTask and updateTask', async () => {
    const input = { listId: fx.listId, title: 'Stored key', priority: 'urgent' as const };
    const createKey = key();
    const created = await createTaskAndRead(testDb.db, fx.ctx, input, createKey);
    const updateInput = { taskId: created.task.id, expectedRevision: 1, changes: { title: 'Stored key again' } };
    const updateKey = key();
    const updated = await updateTaskAndRead(testDb.db, fx.ctx, updateInput, updateKey);

    expect(await failureOf(() => createTaskAndRead(testDb.db, fx.ctx, { ...input, title: 'Other' }, createKey))).toEqual(conflict('idempotency'));
    expect(await failureOf(() => updateTaskAndRead(testDb.db, fx.ctx, { ...updateInput, changes: { title: 'Other' } }, updateKey))).toEqual(conflict('idempotency'));
    expect(await storedKey(fx.ctx, 'create_task', createKey)).toEqual({
      requestHash: requestHash('create_task', normalizeCreateTaskInput(input)),
      response: { id: created.task.id, ref: created.task.ref, revision: 1 },
    });
    expect(await storedKey(fx.ctx, 'update_task', updateKey)).toEqual({
      requestHash: requestHash('update_task', normalizeUpdateTaskInput(updateInput)),
      response: { id: created.task.id, ref: created.task.ref, revision: 2, spawnedRef: null },
    });
    expect(await createTaskOutcome(testDb.db, fx.ctx, input, createKey)).toEqual({ response: { id: created.task.id, ref: created.task.ref, revision: 1 }, replayed: true });
    expect(await updateTaskOutcome(testDb.db, fx.ctx, updateInput, updateKey)).toEqual({
      response: { id: updated.task.id, ref: updated.task.ref, revision: 2, spawnedRef: null },
      replayed: true,
    });
  });

  it('[core:task-write-and-read] (f) createTask and updateTask still give back only the compact response and replayed, without the task', async () => {
    const created = await createTaskOutcome(testDb.db, fx.ctx, { listId: fx.listId, title: 'Compact' }, key());
    const updated = await updateTaskOutcome(testDb.db, fx.ctx, { taskId: created.response.id, expectedRevision: 1, changes: { title: 'Compact 2' } }, key());

    expect(Object.keys(created).sort()).toEqual(['replayed', 'response']);
    expect(Object.keys(updated).sort()).toEqual(['replayed', 'response']);
    expect(Object.keys(created.response).sort()).toEqual(['id', 'ref', 'revision']);
    expect(Object.keys(updated.response).sort()).toEqual(['id', 'ref', 'revision', 'spawnedRef']);
  });
});
