import type { Recurrence } from '@physalis/contracts';
import { createCoreFixture, createList, createTag, createTaskViaCore, endSession, grantAgentSession, openTestDb, taskState, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const NOW = new Date('2026-11-19T15:00:00.000Z');
const SOON = new Date('2026-11-19T15:05:00.000Z');
const LATER = new Date('2026-11-19T15:10:00.000Z');
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const key = () => randomUUID();

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo plans workspace');
});

describe('[core:undo-ignores-plan] the session undo ignores the plan\'s writes', () => {
  it('[core:undo-ignores-plan] the preview and the undo do not touch what the plan applied (neither the occurrence, nor tag and field); the session\'s task moved by the plan stays preserve; the session\'s writes do not list the plan', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    const created = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Created by the agent' }, key(), NOW)).response;
    const recurring = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Recurring', dueDate: '2026-11-20' });
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
    const recurringNow = await core.getTask(fx.ctx, recurring.id);
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const client = (await core.createField(fx.ctx, { name: 'Client', type: 'text', options: [], listIds: [fx.listId] }, key())).response;
    const target = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination' });

    const closing = (
      await core.proposePlan(
        grant.ctx,
        {
          kind: 'bulk_update',
          title: 'Close the recurring one',
          taskIds: [recurring.id],
          changes: { statusId: fx.statusIds.closed, addTagIds: [tag.id], fields: [{ fieldId: client.id, value: 'ACME' }] },
        },
        key(),
        NOW,
      )
    ).response;
    const moving = (await core.proposePlan(grant.ctx, { kind: 'move', title: 'Move the created one', taskIds: [created.id], toListId: target.list.id }, key(), NOW)).response;
    const applied = (await core.approvePlan(fx.ctx, closing.id, key(), SOON)).response.plan.outcome;
    expect((await core.approvePlan(fx.ctx, moving.id, key(), SOON)).response.plan.state).toBe('applied');
    if (applied?.kind !== 'applied') throw new Error('should apply');
    expect(applied.spawnedRefs).toHaveLength(1);
    await endSession(core, fx.ctx, grant.sessionId, SOON);

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(preview.items).toEqual([{ itemId: created.id, ref: created.ref, title: 'Created by the agent', effect: 'preserve', reason: 'changed_after_session', detail: null }]);
    expect(preview).toMatchObject({ comments: [], docs: [], containers: [], alreadyUndone: 0 });

    const before = await taskState(testDb.db, fx.workspaceId, recurring.id);
    const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, key(), LATER);
    expect(response.items).toEqual(preview.items);
    expect(await taskState(testDb.db, fx.workspaceId, recurring.id)).toEqual(before);
    expect(await taskState(testDb.db, fx.workspaceId, created.id)).toMatchObject({ listId: target.list.id, archivedAt: null });
    expect(before.revision).toBe(recurringNow.revision + 1);
    expect((await core.listTaskTags(fx.ctx, recurring.id)).items.map((item) => item.id)).toEqual([tag.id]);
    expect((await core.listTaskFields(fx.ctx, recurring.id)).fields).toEqual({ [client.id]: 'ACME' });

    const writes = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    expect(writes.items.map((write) => write.operation)).toEqual(['create_task']);
  });
});
