import type { UpdateTaskInput } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createList,
  createTaskViaCore,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TaskFactoryInput,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { createCore } from '../../../create-core.ts';
import { getTask } from './read-task.ts';
import { searchTasks } from '../../brain/index.ts';
import { updateTask, updateTaskOutcome } from './update-task.ts';

let testDb: TestDb;
let a: CoreFixture;
let b: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  a = await createCoreFixture(testDb.db, 'Workspace A');
  b = await createCoreFixture(testDb.db, 'Workspace B');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

async function newTask(fx: CoreFixture, fields: Partial<TaskFactoryInput> = {}) {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Review contract', ...fields });
}

function changeOf(taskId: string, changes: UpdateTaskInput['changes'], expectedRevision = 1): UpdateTaskInput {
  return { taskId, expectedRevision, changes };
}

async function writtenState(fx: CoreFixture, taskId: string) {
  return {
    task: await taskState(testDb.db, fx.workspaceId, taskId),
    counts: await workspaceSnapshot(testDb.db, fx.workspaceId),
    keys: await idempotencyEntries(testDb.db, fx.workspaceId),
  };
}

describe('update_task', () => {
  it('writes only the changed fields, raises the revision and updated_at, and stores the activity and the response', async () => {
    const created = await newTask(a, { descriptionMd: 'Original text', priority: 'normal', estimateMinutes: 30 });
    const before = await taskState(testDb.db, a.workspaceId, created.id);

    const outcome = await updateTaskOutcome(
      testDb.db,
      { ...a.ctx, traceId: TRACE },
      changeOf(created.id, {
        title: '  Review the new contract ',
        statusId: a.statusIds.active,
        priority: 'urgent',
        taskType: 'bug',
        startDate: '2026-11-10',
        dueDate: '2026-11-20',
        assigneeActorId: a.agentActorId,
        estimateMinutes: 30,
      }),
      'edit-1',
    );

    expect(outcome).toEqual({ response: { id: created.id, ref: created.ref, revision: 2, spawnedRef: null }, replayed: false });
    const after = await taskState(testDb.db, a.workspaceId, created.id);
    expect(after).toMatchObject({
      title: 'Review the new contract',
      revision: 2,
      descriptionMd: 'Original text',
      statusId: a.statusIds.active,
      priority: 'urgent',
      taskType: 'bug',
      startDate: '2026-11-10',
      dueDate: '2026-11-20',
      assigneeActorId: a.agentActorId,
      estimateMinutes: 30,
      listId: before.listId,
      parentTaskId: null,
      position: before.position,
      archivedAt: null,
    });
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    const read = await getTask(testDb.db, a.ctx, created.id);
    expect(read).toMatchObject({ title: 'Review the new contract', revision: 2, createdAt: created.createdAt, authorActorId: a.actorId });

    const entries = await activityOf(testDb.db, a.workspaceId, created.id);
    expect(entries.map((entry) => entry.operation)).toEqual(['create_task', 'update_task']);
    expect(entries[1]).toEqual({
      actorId: a.actorId,
      operation: 'update_task',
      before: {
        title: 'Review contract',
        statusId: a.statusIds.notStarted,
        priority: 'normal',
        taskType: 'task',
        startDate: null,
        dueDate: null,
        assigneeActorId: null,
      },
      after: {
        title: 'Review the new contract',
        statusId: a.statusIds.active,
        priority: 'urgent',
        taskType: 'bug',
        startDate: '2026-11-10',
        dueDate: '2026-11-20',
        assigneeActorId: a.agentActorId,
      },
      revision: 2,
      traceId: TRACE,
    });
    expect(await idempotencyEntries(testDb.db, a.workspaceId)).toContainEqual({
      actorId: a.actorId,
      operation: 'update_task',
      key: 'edit-1',
      response: { id: created.id, ref: created.ref, revision: 2, spawnedRef: null },
    });
  });

  it('null clears priority, dates, assignee and estimate, and a null description becomes empty', async () => {
    const created = await newTask(a, {
      descriptionMd: 'Something',
      priority: 'high',
      startDate: '2026-11-01',
      dueDate: '2026-11-02',
      assigneeActorId: a.actorId,
      estimateMinutes: 15,
    });

    await updateTask(
      testDb.db,
      a.ctx,
      changeOf(created.id, {
        descriptionMd: null,
        priority: null,
        startDate: null,
        dueDate: null,
        assigneeActorId: null,
        estimateMinutes: null,
      }),
      'clear',
    );

    expect(await getTask(testDb.db, a.ctx, created.id)).toMatchObject({
      descriptionMd: '',
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      revision: 2,
    });
  });

  it('a field outside the explicit list is refused before the database, writing nothing', async () => {
    const created = await newTask(a);
    const state = await writtenState(a, created.id);
    const changes = { title: 'Move', listId: b.listId };

    const error = await domainErrorOf(
      updateTask(testDb.db, a.ctx, { taskId: created.id, expectedRevision: 1, changes }, 'outside-the-list'),
    );

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['changes'], code: 'unrecognized_keys' }] });
    expect(await writtenState(a, created.id)).toEqual(state);
  });

  it('through createCore, updateTask is the same operation, with the replayed flag of the repeat', async () => {
    const created = await newTask(a);
    const core = createCore(testDb.db);
    const input = changeOf(created.id, { priority: 'high' });

    const first = await core.updateTask(a.ctx, input, 'through-core');
    const again = await core.updateTask(a.ctx, input, 'through-core');

    expect(first).toEqual({ response: { id: created.id, ref: created.ref, revision: 2, spawnedRef: null }, replayed: false });
    expect(again).toEqual({ response: first.response, replayed: true });
    expect((await core.getTask(a.ctx, created.ref)).priority).toBe('high');
  });
});

describe('[core:update-revision-conflict] expected revision', () => {
  it('[core:update-revision-conflict] an expected revision that is older or newer is conflict revision, and nothing is written', async () => {
    const created = await newTask(a);
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { title: 'Second version' }), 'v2');
    const state = await writtenState(a, created.id);

    for (const expectedRevision of [1, 3]) {
      const error = await domainErrorOf(
        updateTask(testDb.db, a.ctx, changeOf(created.id, { title: 'Overwrite' }, expectedRevision), `old-${String(expectedRevision)}`),
      );
      expect(error).toEqual({ kind: 'conflict', reason: 'revision' });
    }

    expect(await writtenState(a, created.id)).toEqual(state);
    expect((await getTask(testDb.db, a.ctx, created.id)).title).toBe('Second version');
  });

  it('[core:update-revision-conflict] the key of the conflicting request is not kept: with the right revision, the same key writes', async () => {
    const created = await newTask(a);
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'normal' }), 'another');

    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }, 1), 'reused'))).toEqual({
      kind: 'conflict',
      reason: 'revision',
    });
    expect((await idempotencyEntries(testDb.db, a.workspaceId)).map((entry) => entry.key)).not.toContain('reused');

    const response = await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }, 2), 'reused');
    expect(response.revision).toBe(3);
  });

  it('[core:update-revision-conflict] the revision conflict comes before the other validations and the diff', async () => {
    const created = await newTask(a);
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }), 'v2');
    const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, name: 'Other' });

    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }, 1), 'no-effect-old'))).toEqual({
      kind: 'conflict',
      reason: 'revision',
    });
    expect(
      await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: other.active.id }, 1), 'status-old')),
    ).toEqual({ kind: 'conflict', reason: 'revision' });
  });
});

describe('[core:update-divergent-request] same key, different request', () => {
  it('[core:update-divergent-request] another change, another expected revision or another task with the same key is conflict idempotency', async () => {
    const created = await newTask(a);
    const sibling = await newTask(a, { title: 'Another task' });
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }), 'key');
    const state = await writtenState(a, created.id);

    const divergent: UpdateTaskInput[] = [
      changeOf(created.id, { priority: 'urgent' }),
      changeOf(created.id, { priority: 'high', dueDate: null }),
      changeOf(created.id, { priority: 'high' }, 2),
      changeOf(sibling.id, { priority: 'high' }),
    ];
    for (const input of divergent) {
      expect(await domainErrorOf(updateTask(testDb.db, a.ctx, input, 'key'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    }

    expect(await writtenState(a, created.id)).toEqual(state);
    expect((await taskState(testDb.db, a.workspaceId, sibling.id)).revision).toBe(1);
  });

  it('[core:update-divergent-request] the key is per actor and per operation: the agent and create_task may use the same text', async () => {
    const created = await newTask(a);
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }), 'same-text');
    const { ctx: agent } = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: a.agentActorId });

    const byAgent = await updateTask(testDb.db, agent, changeOf(created.id, { priority: 'urgent' }, 2), 'same-text');
    const creation = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'New' }, 'same-text');

    expect(byAgent.revision).toBe(3);
    expect(creation.ref).toBe('TASK-2');
    expect((await activityOf(testDb.db, a.workspaceId, created.id)).map((entry) => entry.actorId)).toEqual([
      a.actorId,
      a.actorId,
      a.agentActorId,
    ]);
  });
});

describe('[core:update-lost-response] repeat after the commit', () => {
  it('[core:update-lost-response] repeating returns the original response, even with the revision already raised by it and by another write', async () => {
    const created = await newTask(a);
    const input = changeOf(created.id, { title: 'First edit' });
    const original = await updateTaskOutcome(testDb.db, a.ctx, input, 'lost');
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { title: 'Editing later' }, 2), 'posterior');
    const state = await writtenState(a, created.id);

    const replay = await updateTaskOutcome(testDb.db, { ...a.ctx, traceId: TRACE }, input, 'lost');

    expect(original.response.revision).toBe(2);
    expect(replay).toEqual({ response: original.response, replayed: true });
    expect(await writtenState(a, created.id)).toEqual(state);
    expect(state.task).toMatchObject({ title: 'Editing later', revision: 3 });
  });

  it('[core:update-lost-response] the repeat returns the stored response even if the task is archived or deleted afterwards', async () => {
    const archived = await newTask(a);
    const deleted = await newTask(a);
    const archiveInput = changeOf(archived.id, { priority: 'high' });
    const deleteInput = changeOf(deleted.id, { priority: 'high' });
    const archiveOriginal = await updateTask(testDb.db, a.ctx, archiveInput, 'arch');
    const deleteOriginal = await updateTask(testDb.db, a.ctx, deleteInput, 'apg');
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));

    expect(await updateTaskOutcome(testDb.db, a.ctx, archiveInput, 'arch')).toEqual({ response: archiveOriginal, replayed: true });
    expect(await updateTaskOutcome(testDb.db, a.ctx, deleteInput, 'apg')).toEqual({ response: deleteOriginal, replayed: true });
  });
});

describe('[core:replay-update-no-spawned-ref] stored response from before recurrence', () => {
  it('[core:replay-update-no-spawned-ref] a stored response without spawnedRef comes back with spawnedRef null and replayed true, without writing again', async () => {
    const created = await newTask(a);
    const input = changeOf(created.id, { title: 'Before the recurrence' });
    const original = await updateTaskOutcome(testDb.db, a.ctx, input, 'no-spawned');
    await testDb.db.execute(sql`update idempotency_keys set response = response - 'spawnedRef' where workspace_id = ${a.workspaceId} and key = 'no-spawned'`);
    const state = await writtenState(a, created.id);

    const replay = await updateTaskOutcome(testDb.db, a.ctx, input, 'no-spawned');

    expect(original.replayed).toBe(false);
    expect(replay).toEqual({ response: { id: created.id, ref: created.ref, revision: 2, spawnedRef: null }, replayed: true });
    expect(await writtenState(a, created.id)).toEqual(state);
  });
});

describe('[core:update-no-effect] operation with no effect', () => {
  it('[core:update-no-effect] values equal to the current ones do not raise the revision or write an activity, and the stored response carries the current revision', async () => {
    const created = await newTask(a, { descriptionMd: '', priority: 'normal', dueDate: '2026-12-01' });
    const before = await writtenState(a, created.id);

    const outcome = await updateTaskOutcome(
      testDb.db,
      a.ctx,
      changeOf(created.id, {
        title: '  Review contract ',
        descriptionMd: null,
        statusId: a.statusIds.notStarted,
        priority: 'normal',
        taskType: 'task',
        startDate: null,
        dueDate: '2026-12-01',
        assigneeActorId: null,
        estimateMinutes: null,
      }),
      'no-effect',
    );

    expect(outcome).toEqual({ response: { id: created.id, ref: created.ref, revision: 1, spawnedRef: null }, replayed: false });
    const after = await writtenState(a, created.id);
    expect(after.task).toEqual(before.task);
    expect(after.counts).toEqual({ ...before.counts, idempotencyKeys: before.counts.idempotencyKeys + 1 });
    expect(after.keys).toContainEqual({
      actorId: a.actorId,
      operation: 'update_task',
      key: 'no-effect',
      response: { id: created.id, ref: created.ref, revision: 1, spawnedRef: null },
    });
    expect((await activityOf(testDb.db, a.workspaceId, created.id)).map((entry) => entry.operation)).toEqual(['create_task']);
  });

  it('[core:update-no-effect] repeating an operation with no effect returns the same response, even after another write', async () => {
    const created = await newTask(a);
    const input = changeOf(created.id, { priority: null });
    const first = await updateTask(testDb.db, a.ctx, input, 'nothing');
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { priority: 'high' }), 'something');

    expect(await updateTaskOutcome(testDb.db, a.ctx, input, 'nothing')).toEqual({ response: first, replayed: true });
    expect(first.revision).toBe(1);
    expect((await taskState(testDb.db, a.workspaceId, created.id)).revision).toBe(2);
  });

  it('[core:update-no-effect] in a partial change, only the fields that actually change enter the activity', async () => {
    const created = await newTask(a, { priority: 'normal' });

    await updateTask(testDb.db, a.ctx, changeOf(created.id, { title: 'Review contract', priority: 'high' }), 'partial');

    const [, entry] = await activityOf(testDb.db, a.workspaceId, created.id);
    expect(entry).toMatchObject({ before: { priority: 'normal' }, after: { priority: 'high' }, revision: 2 });
  });
});

describe('[core:update-search-refreshed] lexical search after the edit', () => {
  it('[core:update-search-refreshed] the new title is found in search and the old one is not', async () => {
    const created = await newTask(a, { title: 'Annual budget' });

    await updateTask(testDb.db, a.ctx, changeOf(created.id, { title: 'Field trip' }), 'title');

    expect((await searchTasks(testDb.db, a.ctx, { q: 'trip' })).items.map((item) => item.ref)).toEqual([created.ref]);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'budget' })).items).toEqual([]);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'trip' })).items[0]?.title).toBe('Field trip');
  });

  it('[core:update-search-refreshed] the new description is found in search and the old one is not, and the title is still found', async () => {
    const created = await newTask(a, { title: 'Résumé', descriptionMd: 'Talk to the paper supplier' });

    await updateTask(testDb.db, a.ctx, changeOf(created.id, { descriptionMd: 'Schedule external audit' }), 'description');

    expect((await searchTasks(testDb.db, a.ctx, { q: 'audit' })).items.map((item) => item.ref)).toEqual([created.ref]);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'supplier' })).items).toEqual([]);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'resume' })).items.map((item) => item.ref)).toEqual([created.ref]);
  });

  it('[core:update-search-refreshed] the tsv is the same expression as on create: editing gives the tsv of a task created with the same texts', async () => {
    const edited = await newTask(a, { title: 'Before', descriptionMd: 'Old text' });
    const fresh = await newTask(a, { title: 'Launch action', descriptionMd: 'Check the final version' });

    await updateTask(
      testDb.db,
      a.ctx,
      changeOf(edited.id, { title: 'Launch action', descriptionMd: 'Check the final version' }),
      'same-tsv',
    );

    expect((await taskState(testDb.db, a.workspaceId, edited.id)).tsv).toBe((await taskState(testDb.db, a.workspaceId, fresh.id)).tsv);
  });

  it('[core:update-search-refreshed] changing only other fields does not recompute the tsv', async () => {
    const created = await newTask(a, { title: 'Annual budget' });
    await testDb.db
      .update(tasks)
      .set({ tsv: sql`'brand'::tsvector` })
      .where(and(eq(tasks.workspaceId, a.workspaceId), eq(tasks.itemId, created.id)));

    await updateTask(
      testDb.db,
      a.ctx,
      changeOf(created.id, { priority: 'high', statusId: a.statusIds.active, dueDate: '2026-12-01', estimateMinutes: 5 }),
      'others',
    );

    const state = await taskState(testDb.db, a.workspaceId, created.id);
    expect(state.tsv).toBe("'brand'");
    expect(state.revision).toBe(2);
  });
});

describe('[core:update-validations] validations against the current state', () => {
  it('[core:update-validations] a status from another list is status_outside_list; a nonexistent status or one from another workspace is not_found', async () => {
    const created = await newTask(a);
    const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, name: 'Another list' });
    const state = await writtenState(a, created.id);

    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: other.active.id }), 's1'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'statusId'], code: 'status_outside_list' }],
    });
    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: randomUUID() }), 's2'))).toEqual({
      kind: 'not_found',
      resource: 'status',
    });
    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: b.statusIds.active }), 's3'))).toEqual({
      kind: 'not_found',
      resource: 'status',
    });
    expect(await writtenState(a, created.id)).toEqual(state);
  });

  it('[core:update-validations] start and due date are checked with the current values plus the changes', async () => {
    const created = await newTask(a, { startDate: '2026-11-10', dueDate: '2026-11-20' });
    const state = await writtenState(a, created.id);

    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { startDate: '2026-11-21' }), 'd1'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'startDate'], code: 'start_after_due' }],
    });
    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { dueDate: '2026-11-09' }), 'd2'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'dueDate'], code: 'start_after_due' }],
    });
    expect(await writtenState(a, created.id)).toEqual(state);

    await updateTask(testDb.db, a.ctx, changeOf(created.id, { startDate: '2026-12-01', dueDate: null }), 'd3');
    await updateTask(testDb.db, a.ctx, changeOf(created.id, { startDate: '2026-12-05', dueDate: '2026-12-06' }, 2), 'd4');
    expect(await getTask(testDb.db, a.ctx, created.id)).toMatchObject({ startDate: '2026-12-05', dueDate: '2026-12-06', revision: 3 });
  });

  it('[core:update-validations] an assignee from another workspace or a nonexistent one is not_found; the agent of the workspace is accepted', async () => {
    const created = await newTask(a);
    const state = await writtenState(a, created.id);

    for (const assigneeActorId of [b.actorId, b.agentActorId, randomUUID()]) {
      expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { assigneeActorId }), `r-${assigneeActorId}`))).toEqual({
        kind: 'not_found',
        resource: 'actor',
      });
    }
    expect(await writtenState(a, created.id)).toEqual(state);

    await updateTask(testDb.db, a.ctx, changeOf(created.id, { assigneeActorId: a.agentActorId }), 'r-agent');
    expect((await getTask(testDb.db, a.ctx, created.id)).assigneeActorId).toBe(a.agentActorId);
  });

  it('[core:update-validations] an archived task is task_archived; a deleted, nonexistent or other-workspace task is not_found', async () => {
    const archived = await newTask(a, { title: 'Archived one' });
    const deleted = await newTask(a, { title: 'Deleted one' });
    const foreign = await newTask(b, { title: 'From other workspace' });
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));
    const states = [await writtenState(a, archived.id), await writtenState(a, deleted.id), await writtenState(b, foreign.id)];

    expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(archived.id, { priority: 'high' }), 't1'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskId'], code: 'task_archived' }],
    });
    for (const taskId of [deleted.id, foreign.id, randomUUID()]) {
      expect(await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(taskId, { priority: 'high' }), `t-${taskId}`))).toEqual({
        kind: 'not_found',
        resource: 'task',
      });
    }

    expect([await writtenState(a, archived.id), await writtenState(a, deleted.id), await writtenState(b, foreign.id)]).toEqual(states);
  });

  it('[core:update-validations] an actor from another workspace is forbidden, writing nothing', async () => {
    const created = await newTask(a);
    const state = await writtenState(a, created.id);

    expect(
      await domainErrorOf(
        updateTask(testDb.db, { workspaceId: a.workspaceId, actorId: b.actorId }, changeOf(created.id, { priority: 'high' }), 'intruder'),
      ),
    ).toEqual({ kind: 'forbidden' });
    expect(await writtenState(a, created.id)).toEqual(state);
  });

  it('[core:update-validations] a validation refusal undoes the key reservation: the same key serves the corrected request', async () => {
    const created = await newTask(a);
    const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, name: 'Other' });
    await domainErrorOf(updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: other.active.id }), 'fix'));

    const response = await updateTask(testDb.db, a.ctx, changeOf(created.id, { statusId: a.statusIds.closed }), 'fix');

    expect(response.revision).toBe(2);
    expect((await getTask(testDb.db, a.ctx, created.id)).statusId).toBe(a.statusIds.closed);
  });
});

describe('[core:update-subtask-does-not-propagate] subtasks', () => {
  it('[core:update-subtask-does-not-propagate] changing a subtask does not change the revision, updated_at or activity of the parent', async () => {
    const parent = await newTask(a, { title: 'Parent' });
    const child = await newTask(a, { title: 'Child', parentTaskId: parent.id });
    const parentBefore = await taskState(testDb.db, a.workspaceId, parent.id);

    await updateTask(testDb.db, a.ctx, changeOf(child.id, { title: 'Edited child', statusId: a.statusIds.closed }), 'child');

    expect(await taskState(testDb.db, a.workspaceId, parent.id)).toEqual(parentBefore);
    expect((await activityOf(testDb.db, a.workspaceId, parent.id)).map((entry) => entry.operation)).toEqual(['create_task']);
    expect(await getTask(testDb.db, a.ctx, child.id)).toMatchObject({ title: 'Edited child', parentTaskId: parent.id, revision: 2 });
  });
});
