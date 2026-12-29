import { items } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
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

describe('[core:read-by-ref] reading a task', () => {
  it('[core:read-by-ref] by ref, in any case, returns the same task as by id', async () => {
    await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'First' });
    const second = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Second', descriptionMd: 'Details' });

    const byRef = await getTask(testDb.db, a.ctx, 'TASK-2');

    expect(byRef).toEqual(second);
    expect(await getTask(testDb.db, a.ctx, 'task-2')).toEqual(second);
    expect(byRef).toMatchObject({ ref: 'TASK-2', title: 'Second', descriptionMd: 'Details', archivedAt: null });
    expect(byRef.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('[core:read-by-ref] the same ref in two workspaces: each context reads its own', async () => {
    const inA = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'From A' });
    const inB = await createTaskViaCore(testDb.db, { ...b.ctx, listId: b.listId, title: 'From B' });

    expect(inA.ref).toBe(inB.ref);
    expect((await getTask(testDb.db, a.ctx, inA.ref)).id).toBe(inA.id);
    expect((await getTask(testDb.db, b.ctx, inB.ref)).id).toBe(inB.id);
  });

  it('[core:read-by-ref] a task from another workspace, by id, is not_found', async () => {
    const inB = await createTaskViaCore(testDb.db, { ...b.ctx, listId: b.listId, title: 'From B' });

    expect(await domainErrorOf(getTask(testDb.db, a.ctx, inB.id))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:read-by-ref] deleted is not_found by id and by ref; a nonexistent ref or id too', async () => {
    const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Will vanish' });
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, task.id));

    for (const locator of [task.id, task.ref, 'TASK-99', randomUUID()]) {
      expect(await domainErrorOf(getTask(testDb.db, a.ctx, locator))).toEqual({ kind: 'not_found', resource: 'task' });
    }
  });

  it('[core:read-by-ref] archived comes with the archive date in ISO', async () => {
    const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Archived one' });
    await testDb.db.update(items).set({ archivedAt: new Date('2026-11-01T10:30:00.000Z') }).where(eq(items.id, task.id));

    expect((await getTask(testDb.db, a.ctx, task.ref)).archivedAt).toBe('2026-11-01T10:30:00.000Z');
  });

  it('[core:read-by-ref] text that is neither an id nor a ref is validation, and an actor without access is forbidden', async () => {
    const task = await createTaskViaCore(testDb.db, { ...a.ctx, listId: a.listId, title: 'Any' });

    expect(await domainErrorOf(getTask(testDb.db, a.ctx, 'task one'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['task'], code: 'invalid_locator' }],
    });
    expect(await domainErrorOf(getTask(testDb.db, { workspaceId: a.workspaceId, actorId: b.actorId }, task.id))).toEqual({
      kind: 'forbidden',
    });
  });
});
