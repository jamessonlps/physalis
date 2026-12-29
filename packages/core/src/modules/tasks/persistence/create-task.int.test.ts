import { DESCRIPTION_MAX_LENGTH, type CreateTaskInput } from '@physalis/contracts';
import { activity, idempotencyKeys, items, refCounters, statuses, tasks } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createTaskViaCore,
  grantAgentSession,
  openTestDb,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { SEARCH_DESCRIPTION_LIMIT } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { getTask } from './read-task.ts';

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

describe('create_task', () => {
  it('creates item and task with revision 1, counter ref, activity with the state afterwards, and the stored response', async () => {
    const response = await createTask(
      testDb.db,
      { ...a.ctx, traceId: TRACE },
      {
        listId: a.listId,
        title: '  Review the launch action ',
        descriptionMd: 'Check the final version.',
        taskType: 'milestone',
        priority: 'high',
        startDate: '2026-11-02',
        dueDate: '2026-11-30',
        assigneeActorId: a.agentActorId,
        estimateMinutes: 45,
      },
      'request-1',
    );

    expect(response.ref).toBe('TASK-1');
    expect(response.revision).toBe(1);
    expect(response.id).toMatch(/^[0-9a-f-]{36}$/);
    const task = await getTask(testDb.db, a.ctx, response.id);
    expect(task).toMatchObject({
      id: response.id,
      workspaceId: a.workspaceId,
      ref: 'TASK-1',
      title: 'Review the launch action',
      descriptionMd: 'Check the final version.',
      listId: a.listId,
      parentTaskId: null,
      statusId: a.statusIds.notStarted,
      taskType: 'milestone',
      priority: 'high',
      startDate: '2026-11-02',
      dueDate: '2026-11-30',
      assigneeActorId: a.agentActorId,
      estimateMinutes: 45,
      position: 'a0',
      revision: 1,
      authorActorId: a.actorId,
      archivedAt: null,
    });
    const [item] = await testDb.db.select().from(items).where(eq(items.id, response.id));
    expect(item).toMatchObject({ type: 'task', revision: 1, ref: 'TASK-1', authorActorId: a.actorId, deletedAt: null });

    const log = await testDb.db.select().from(activity).where(eq(activity.itemId, response.id));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      workspaceId: a.workspaceId,
      actorId: a.actorId,
      operation: 'create_task',
      before: null,
      after: task,
      revision: 1,
      traceId: TRACE,
    });

    const [stored] = await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, a.workspaceId));
    expect(stored).toMatchObject({ actorId: a.actorId, operation: 'create_task', key: 'request-1', response });
    expect(stored?.requestHash).toMatch(/^[0-9a-f]{64}$/);
    const [counter] = await testDb.db.select().from(refCounters).where(eq(refCounters.workspaceId, a.workspaceId));
    expect(counter).toMatchObject({ prefix: 'TASK', nextNumber: 2 });
  });

  it('without a trace in the context or a telemetry SDK, the activity has no trace_id', async () => {
    const { id } = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Without trace' }, 'without-trace');

    const [entry] = await testDb.db.select({ traceId: activity.traceId }).from(activity).where(eq(activity.itemId, id));
    expect(entry).toEqual({ traceId: null });
  });

  it('each workspace has its own counter: the refs follow 1, 2, 3 in A and start at 1 in B', async () => {
    const refsA = [];
    for (const title of ['one', 'two', 'three']) {
      refsA.push((await createTask(testDb.db, a.ctx, { listId: a.listId, title }, randomUUID())).ref);
    }
    const inB = await createTask(testDb.db, b.ctx, { listId: b.listId, title: 'one' }, randomUUID());

    expect(refsA).toEqual(['TASK-1', 'TASK-2', 'TASK-3']);
    expect(inB.ref).toBe('TASK-1');
  });

  it('computes the tsv in SQL: title with weight A, full description with weight B (the word at character 49,900 gets in), and without accents', async () => {
    const tail = 'finalkeyword';
    const head = 'Taste crème brûlée. ';
    const description = `${head}${'lexical '.repeat(6235)}${tail}`;
    expect(description.indexOf(tail)).toBe(SEARCH_DESCRIPTION_LIMIT - 100);
    const { id } = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Review résumé', descriptionMd: description }, 'tsv');

    const result = await testDb.pool.query<{ tsv: string }>('SELECT tsv::text AS tsv FROM tasks WHERE item_id = $1', [id]);
    const tsv = result.rows[0]?.tsv ?? '';
    expect(tsv).toMatch(/'resum\w*':2A/);
    expect(tsv).toMatch(/'review\w*':1A/);
    expect(tsv).toMatch(/'crem\w*':\d+B/);
    expect(tsv).toMatch(/'finalkeyw\w*':\d+B/);
    expect(tsv).not.toMatch(/'finalkeyw\w*':\d+A/);
    const [task] = await testDb.db.select({ descriptionMd: tasks.descriptionMd }).from(tasks).where(eq(tasks.itemId, id));
    expect(task?.descriptionMd).toBe(description);
  });

  it('the position is the next fractional key at the end of the list, and each parent has its own sequence', async () => {
    const first = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'first' });
    const second = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'second' });
    const child = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'child', parentTaskId: first.id });
    const third = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'third' });

    expect([first.position, second.position, third.position]).toEqual(['a0', 'a1', 'a2']);
    expect(child).toMatchObject({ position: 'a0', parentTaskId: first.id });
  });

  describe('[core:task-type-on-creation] task type on creation', () => {
    it('[core:task-type-on-creation] without a type, or with a null type, writes and returns task', async () => {
      const absent = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Without type' });
      const nulled = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Type null', taskType: null });

      expect(absent.taskType).toBe('task');
      expect(nulled.taskType).toBe('task');
      const rows = await testDb.db.select({ taskType: tasks.taskType }).from(tasks).where(eq(tasks.workspaceId, a.workspaceId));
      expect(rows).toEqual([{ taskType: 'task' }, { taskType: 'task' }]);
    });

    it('[core:task-type-on-creation] each informed type is written, read back and stored in the activity', async () => {
      for (const taskType of ['bug', 'improvement', 'research', 'milestone'] as const) {
        const created = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: `Of the type ${taskType}`, taskType });

        expect(created.taskType).toBe(taskType);
        expect((await getTask(testDb.db, a.ctx, created.ref)).taskType).toBe(taskType);
        const [entry] = await testDb.db.select({ after: activity.after }).from(activity).where(eq(activity.itemId, created.id));
        expect(entry?.after).toMatchObject({ taskType });
      }
    });

    it('[core:task-type-on-creation] an invalid type is validation on the taskType field, writing nothing', async () => {
      const before = await workspaceSnapshot(testDb.db, a.workspaceId);

      const input = z.custom<CreateTaskInput>().parse({ listId: a.listId, title: 'x', taskType: 'epico' });

      const error = await domainErrorOf(createTask(testDb.db, a.ctx, input, 'type-invalid'));

      expect(error).toEqual({ kind: 'validation', issues: [{ path: ['taskType'], code: 'invalid_value' }] });
      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(before);
    });

    it('[core:task-type-on-creation] the request hash includes the type: repeating the key with another type is a conflict, and with the same type it returns the stored response', async () => {
      const first = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Same title', taskType: 'bug' }, 'key-type');

      const sameType = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Same title', taskType: 'bug' }, 'key-type');
      const otherType = await domainErrorOf(
        createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Same title', taskType: 'research' }, 'key-type'),
      );

      expect(sameType).toEqual(first);
      expect(otherType).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
      expect((await workspaceSnapshot(testDb.db, a.workspaceId)).tasks).toBe(1);
    });
  });

  describe('[core:default-status] status of the new task', () => {
    it('[core:default-status] without a status, uses the default of the not_started group of the list', async () => {
      const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Default' });

      expect(task.statusId).toBe(a.statusIds.notStarted);
    });

    it('[core:default-status] the default is the one of the list the task belongs to, not one from another list in the workspace', async () => {
      const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId, name: 'Another list' });

      const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: other.list.id, title: 'In another' });

      expect(task.statusId).toBe(other.notStarted.id);
      expect(task.statusId).not.toBe(a.statusIds.notStarted);
    });

    it('[core:default-status] a status informed from the list itself is kept', async () => {
      const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Active one', statusId: a.statusIds.active });

      expect(task.statusId).toBe(a.statusIds.active);
    });

    it('[core:default-status] a status from another list in the workspace is refused, writing nothing', async () => {
      const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId });
      const before = await workspaceSnapshot(testDb.db, a.workspaceId);

      const error = await domainErrorOf(
        createTask(testDb.db, a.ctx, { listId: a.listId, title: 'x', statusId: other.active.id }, 'status-another-list'),
      );

      expect(error).toEqual({ kind: 'validation', issues: [{ path: ['statusId'], code: 'status_outside_list' }] });
      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(before);
    });

    it('[core:default-status] a list without a not_started default status refuses the task without a status', async () => {
      await testDb.db
        .update(statuses)
        .set({ isDefault: false })
        .where(and(eq(statuses.listId, a.listId), eq(statuses.group, 'not_started')));

      const error = await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'x' }, 'no-default'));

      expect(error).toEqual({ kind: 'validation', issues: [{ path: ['statusId'], code: 'list_without_default_status' }] });
      expect((await workspaceSnapshot(testDb.db, a.workspaceId)).tasks).toBe(0);
    });
  });

  describe('[core:subtask-other-list] subtasks', () => {
    it('[core:subtask-other-list] a subtask under the same parent and in the same list is created with the parentTaskId', async () => {
      const parent = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Parent' });

      const child = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Child', parentTaskId: parent.id });

      expect(child).toMatchObject({ parentTaskId: parent.id, listId: a.listId });
    });

    it('[core:subtask-other-list] a parent in another list of the workspace is refused, writing nothing', async () => {
      const other = await createList(testDb.db, { workspaceId: a.workspaceId, spaceId: a.spaceId });
      const parent = await createTaskViaCore(testDb.db, { ...a.ctx, listId: other.list.id, title: 'Parent in another list' });
      const before = await workspaceSnapshot(testDb.db, a.workspaceId);

      const error = await domainErrorOf(
        createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Child', parentTaskId: parent.id }, 'another-list'),
      );

      expect(error).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] });
      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(before);
    });

    it('[core:subtask-other-list] an archived parent is refused and a deleted parent is not_found', async () => {
      const archived = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Archived' });
      const deleted = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Deleted' });
      await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
      await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));

      expect(
        await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'f', parentTaskId: archived.id }, 'p-arch')),
      ).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] });
      expect(
        await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'f', parentTaskId: deleted.id }, 'p-apag')),
      ).toEqual({ kind: 'not_found', resource: 'task' });
      expect(
        await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'f', parentTaskId: randomUUID() }, 'p-nothing')),
      ).toEqual({ kind: 'not_found', resource: 'task' });
    });
  });

  describe('[core:cross-workspace] workspace isolation', () => {
    it('[core:cross-workspace] list, status, parent and assignee from another workspace give not_found, writing nothing', async () => {
      const parentInB = await createTaskViaCore(testDb.db, { ...b.ctx, listId: b.listId, title: 'Parent in B' });
      const beforeA = await workspaceSnapshot(testDb.db, a.workspaceId);
      const beforeB = await workspaceSnapshot(testDb.db, b.workspaceId);

      const attempts = [
        { input: { listId: b.listId, title: 'x' }, error: { kind: 'not_found', resource: 'list' } },
        { input: { listId: a.listId, title: 'x', statusId: b.statusIds.active }, error: { kind: 'not_found', resource: 'status' } },
        { input: { listId: a.listId, title: 'x', parentTaskId: parentInB.id }, error: { kind: 'not_found', resource: 'task' } },
        { input: { listId: a.listId, title: 'x', assigneeActorId: b.actorId }, error: { kind: 'not_found', resource: 'actor' } },
      ];
      for (const [index, attempt] of attempts.entries()) {
        expect(await domainErrorOf(createTask(testDb.db, a.ctx, attempt.input, `crosswise-${String(index)}`))).toEqual(attempt.error);
      }

      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(beforeA);
      expect(await workspaceSnapshot(testDb.db, b.workspaceId)).toEqual(beforeB);
    });

    it('[core:cross-workspace] an assignee that does not exist is not_found, and one from the workspace itself is accepted', async () => {
      expect(
        await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'x', assigneeActorId: randomUUID() }, 'resp')),
      ).toEqual({ kind: 'not_found', resource: 'actor' });
      const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'x', assigneeActorId: a.agentActorId });
      expect(task.assigneeActorId).toBe(a.agentActorId);
    });
  });

  describe('[core:actor-no-access] actor of the context', () => {
    it('[core:actor-no-access] an actor from another workspace, a nonexistent actor and a nonexistent workspace give forbidden, writing nothing', async () => {
      const beforeA = await workspaceSnapshot(testDb.db, a.workspaceId);
      const beforeB = await workspaceSnapshot(testDb.db, b.workspaceId);
      const contexts = [
        { workspaceId: a.workspaceId, actorId: b.actorId },
        { workspaceId: a.workspaceId, actorId: randomUUID() },
        { workspaceId: randomUUID(), actorId: a.actorId },
      ];

      for (const [index, ctx] of contexts.entries()) {
        expect(await domainErrorOf(createTask(testDb.db, ctx, { listId: a.listId, title: 'x' }, `without-access-${String(index)}`))).toEqual({
          kind: 'forbidden',
        });
      }

      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(beforeA);
      expect(await workspaceSnapshot(testDb.db, b.workspaceId)).toEqual(beforeB);
    });

    it('[core:actor-no-access] the agent of the workspace can create and remains the author', async () => {
      const { ctx } = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: a.agentActorId });
      const { id } = await createTask(testDb.db, ctx, { listId: a.listId, title: 'Of the agent' }, 'agent');

      expect((await getTask(testDb.db, ctx, id)).authorActorId).toBe(a.agentActorId);
    });
  });

  describe('validation', () => {
    it('an invalid request, key or context is refused before the database, and the key stays free', async () => {
      const before = await workspaceSnapshot(testDb.db, a.workspaceId);

      expect(await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: '   ' }, 'key-free'))).toEqual({
        kind: 'validation',
        issues: [{ path: ['title'], code: 'too_small' }],
      });
      expect(await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'ok' }, 'with space'))).toEqual({
        kind: 'validation',
        issues: [{ path: ['idempotencyKey'], code: 'invalid_format' }],
      });
      expect(
        await domainErrorOf(createTask(testDb.db, { workspaceId: 'ws', actorId: a.actorId }, { listId: a.listId, title: 'ok' }, 'k')),
      ).toMatchObject({ kind: 'validation', issues: [{ path: ['context', 'workspaceId'] }] });
      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(before);

      const created = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Valid just now' }, 'key-free');
      expect(created.ref).toBe('TASK-1');
    });

    it('[core:create-description-nfc] a description that only goes over the limit after NFC is validation too_big, and nothing is written', async () => {
      await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Previous Task' }, 'previous');
      const before = await workspaceSnapshot(testDb.db, a.workspaceId);
      const descriptionMd = '\u0958'.repeat(DESCRIPTION_MAX_LENGTH / 2 + 1);

      const error = await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Long', descriptionMd }, 'nfc-long'));

      expect(error).toEqual({ kind: 'validation', issues: [{ path: ['descriptionMd'], code: 'too_big' }] });
      expect(await workspaceSnapshot(testDb.db, a.workspaceId)).toEqual(before);
      expect(before).toMatchObject({ items: 1, tasks: 1, activity: 1, idempotencyKeys: 1, nextTaskNumber: 2 });

      const fits = '\u0958'.repeat(DESCRIPTION_MAX_LENGTH / 2);
      const created = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'Long', descriptionMd: fits }, 'nfc-long');
      expect(created.ref).toBe('TASK-2');
      expect((await getTask(testDb.db, a.ctx, created.id)).descriptionMd).toHaveLength(DESCRIPTION_MAX_LENGTH);
    });

    it('a refusal in the middle (invalid parent) undoes the key reservation: the same key serves a corrected request', async () => {
      const key = 'corrected-after';
      await domainErrorOf(createTask(testDb.db, a.ctx, { listId: a.listId, title: 'x', parentTaskId: randomUUID() }, key));

      const created = await createTask(testDb.db, a.ctx, { listId: a.listId, title: 'x' }, key);

      expect(created.ref).toBe('TASK-1');
      expect((await workspaceSnapshot(testDb.db, a.workspaceId)).idempotencyKeys).toBe(1);
    });
  });
});
