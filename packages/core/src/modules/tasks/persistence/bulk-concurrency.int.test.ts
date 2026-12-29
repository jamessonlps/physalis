import type { Recurrence, TaskOutput } from '@physalis/contracts';
import { activityOf, createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the concurrent batch');
});

const NOW = new Date('2026-11-17T15:00:00.000Z');
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const key = () => randomUUID();

function task(title: string, overrides: Record<string, unknown> = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

function expectOnlyRevisionConflicts(outcomes: PromiseSettledResult<unknown>[]): void {
  for (const outcome of outcomes) {
    if (outcome.status === 'fulfilled') continue;
    expect(outcome.reason).toBeInstanceOf(DomainFailure);
    expect(outcome.reason instanceof DomainFailure ? outcome.reason.error : null).toEqual({ kind: 'conflict', reason: 'revision' });
  }
}

describe('[core:concurrent-batch] the batch at the same time as other writes', () => {
  it('[core:concurrent-batch] with update_task, reorder_task in the same list, another batch in the opposite order, and the rule stored on the task it closes: coherent, at most one occurrence per task', async () => {
    for (let round = 0; round < 4; round += 1) {
      const recurring = await task(`Recurring ${String(round)}`, { dueDate: '2026-11-20', statusId: fx.statusIds.active });
      const edited = await task(`Edited ${String(round)}`, { statusId: fx.statusIds.active });
      const reordered = await task(`Reordered ${String(round)}`, { statusId: fx.statusIds.active });
      const ruled = await task(`Rule in the middle ${String(round)}`, { dueDate: '2026-11-20', statusId: fx.statusIds.active });
      await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
      const all = [recurring, edited, reordered, ruled];
      const items = all.map((item) => ({ taskId: item.id, expectedRevision: item.revision }));

      const outcomes = await Promise.allSettled([
        core.bulkUpdateTasks(fx.ctx, { tasks: items, changes: { statusId: fx.statusIds.closed } }, key(), NOW),
        core.bulkUpdateTasks(fx.ctx, { tasks: [...items].reverse(), changes: { priority: 'high', statusId: fx.statusIds.closed } }, key(), NOW),
        core.updateTask(fx.ctx, { taskId: edited.id, expectedRevision: edited.revision, changes: { estimateMinutes: 15 } }, key(), NOW),
        core.reorderTask(fx.ctx, { taskId: reordered.id, expectedRevision: reordered.revision, beforeTaskId: null, afterTaskId: null }, key(), NOW),
        core.setTaskRecurrence(fx.ctx, ruled.id, { recurrence: daily }, key(), NOW),
      ]);

      expectOnlyRevisionConflicts(outcomes);
      expect(outcomes.slice(0, 2).map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);
      for (const item of all) {
        const spawned = (await activityOf(testDb.db, fx.workspaceId, item.id)).filter((row) => row.operation === 'spawn_occurrence');
        expect(spawned.length).toBeLessThanOrEqual(1);
        const current = await core.getTask(fx.ctx, item.id);
        expect(current.revision).toBeGreaterThanOrEqual(1);
      }
      const recurringSpawns = (await activityOf(testDb.db, fx.workspaceId, recurring.id)).filter((row) => row.operation === 'spawn_occurrence');
      expect(recurringSpawns).toHaveLength(1);
    }
  });
});
