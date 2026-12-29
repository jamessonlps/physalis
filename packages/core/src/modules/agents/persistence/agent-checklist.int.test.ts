import type { AgentUpdateChecklistInput } from '@physalis/contracts';
import { activity, checklistItems, checklists } from '@physalis/db';
import {
  createChecklist,
  createCoreFixture,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let grant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for checklists from the agent');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

const key = () => randomUUID();
const newTask = (title = 'Task') => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;
const checklistsOf = async (taskId: string) => (await core.listChecklists(fx.ctx, taskId)).items;
type Ops = AgentUpdateChecklistInput['ops'];
const run = (taskId: string, revision: number, ops: Ops, idempotencyKey = key()) => core.agentUpdateChecklist(grant.ctx, taskId, { expectedRevision: revision, ops }, idempotencyKey);

function checklistActivity(taskId: string) {
  return testDb.db
    .select({ operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId, actorId: activity.actorId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId)))
    .orderBy(asc(activity.createdAt), asc(activity.id))
    .then((rows) => rows.filter((row) => row.operation.includes('checklist')));
}

describe('[core:agent-checklist] the agent\'s update_checklist', () => {
  it('[core:agent-checklist] the four operations in order: creates, adds by name and by id, renames and marks; ids in the response, one more revision and one activity per change with the session', async () => {
    const target = await newTask();
    const existing = await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, title: 'Old', items: [{ text: 'Step 1' }, { text: 'Step 2', done: true }] });
    const [step1, step2] = existing.items;
    if (step1 === undefined || step2 === undefined) throw new Error('items missing');

    const { response, replayed } = await core.agentUpdateChecklist(
      grant.ctx,
      target.id,
      {
        expectedRevision: 1,
        ops: [
          { op: 'create_checklist', name: '  Plan  ' },
          { op: 'add_item', checklistName: 'plan', text: 'First' },
          { op: 'add_item', checklistId: existing.checklist.id, text: 'Step 3' },
          { op: 'rename_item', itemId: step1.id, text: 'Step one' },
          { op: 'set_item_checked', itemId: step1.id, checked: true },
          { op: 'set_item_checked', itemId: step2.id, checked: false },
        ],
      },
      key(),
    );

    expect(replayed).toBe(false);
    expect(response).toMatchObject({ id: target.id, ref: target.ref, revision: 2 });
    expect(response.results.map((result) => [result.op, result.itemId === null, result.changed])).toEqual([
      ['create_checklist', true, true],
      ['add_item', false, true],
      ['add_item', false, true],
      ['rename_item', false, true],
      ['set_item_checked', false, true],
      ['set_item_checked', false, true],
    ]);
    const [old, plan] = await checklistsOf(target.id);
    expect(old?.items.map((item) => [item.text, item.done])).toEqual([
      ['Step one', true],
      ['Step 2', false],
      ['Step 3', false],
    ]);
    expect(plan).toMatchObject({ title: 'Plan', items: [{ text: 'First', done: false }] });
    expect(response.results[0]?.checklistId).toBe(plan?.id);
    expect(response.results[1]).toMatchObject({ checklistId: plan?.id, itemId: plan?.items[0]?.id });
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(2);

    const entries = await checklistActivity(target.id);
    expect(entries.map((entry) => entry.operation)).toEqual(['create_checklist', 'add_checklist_item', 'add_checklist_item', 'update_checklist_item', 'update_checklist_item', 'update_checklist_item']);
    expect(entries.every((entry) => entry.revision === 2 && entry.sessionId === grant.sessionId && entry.actorId === fx.agentActorId)).toBe(true);
    expect(entries[1]?.after).toMatchObject({ checklistId: plan?.id, title: 'Plan', text: 'First', itemId: plan?.items[0]?.id });
    expect(entries[3]).toMatchObject({ before: { text: 'Step 1', done: false, itemId: step1.id }, after: { text: 'Step one', done: false } });
    expect(await used()).toBe(1);
  });

  it('[core:agent-checklist] what is already like that does not change: no activity, no revision bump, and the operation shows with changed false', async () => {
    const target = await newTask();
    const existing = await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, items: [{ text: 'Step', done: true }] });
    const item = existing.items[0];
    if (item === undefined) throw new Error('item missing');

    const { response } = await run(target.id, 1, [
      { op: 'rename_item', itemId: item.id, text: 'Step' },
      { op: 'set_item_checked', itemId: item.id, checked: true },
    ]);

    expect(response.revision).toBe(1);
    expect(response.results.map((result) => result.changed)).toEqual([false, false]);
    expect(await checklistActivity(target.id)).toEqual([]);
    expect(await used()).toBe(1);
  });

  it('[core:agent-checklist] accepts up to 50 operations and refuses 51 or none; the first invalid one brings everything down, pointed at ops[i], with nothing left of what came before', async () => {
    const target = await newTask();
    const fifty: Ops = Array.from({ length: 50 }, (_unused, index) => ({ op: 'create_checklist' as const, name: `Checklist ${String(index)}` }));
    const done = await run(target.id, 1, fifty);
    expect(done.response.results).toHaveLength(50);
    expect(await checklistsOf(target.id)).toHaveLength(50);
    expect(await used()).toBe(1);

    const tooMany = await domainErrorOf(run(target.id, 2, [...fifty, { op: 'create_checklist', name: 'One More' }]));
    expect(tooMany).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(run(target.id, 2, []))).toMatchObject({ kind: 'validation' });

    const other = await newTask('Other');
    const foreign = await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: other.id, items: [{ text: 'From another task' }] });
    const [foreignItem] = foreign.items;
    if (foreignItem === undefined) throw new Error('item missing');
    const before = (await testDb.db.select({ id: checklists.id }).from(checklists).where(eq(checklists.workspaceId, fx.workspaceId))).length;
    const failures: Ops[] = [
      [{ op: 'create_checklist', name: 'Some' }, { op: 'add_item', checklistName: 'None', text: 'x' }],
      [{ op: 'create_checklist', name: 'Some' }, { op: 'add_item', checklistId: foreign.checklist.id, text: 'x' }],
      [{ op: 'create_checklist', name: 'Some' }, { op: 'rename_item', itemId: foreignItem.id, text: 'x' }],
      [{ op: 'create_checklist', name: 'Some' }, { op: 'set_item_checked', itemId: randomUUID(), checked: true }],
    ];
    const errors = [];
    for (const ops of failures) errors.push(await domainErrorOf(run(target.id, 2, ops)));
    expect(errors).toEqual([
      { kind: 'validation', issues: [{ path: ['ops', 1, 'checklistName'], code: 'unknown_checklist' }] },
      { kind: 'validation', issues: [{ path: ['ops', 1, 'checklistId'], code: 'unknown_checklist' }] },
      { kind: 'validation', issues: [{ path: ['ops', 1, 'itemId'], code: 'unknown_checklist_item' }] },
      { kind: 'validation', issues: [{ path: ['ops', 1, 'itemId'], code: 'unknown_checklist_item' }] },
    ]);
    expect((await testDb.db.select({ id: checklists.id }).from(checklists).where(eq(checklists.workspaceId, fx.workspaceId))).length).toBe(before);
    expect((await testDb.db.select({ id: checklistItems.id }).from(checklistItems).where(eq(checklistItems.checklistId, foreign.checklist.id))).length).toBe(1);
    expect(await used()).toBe(1);
  });

  it('[core:agent-checklist] a repeated title is ambiguous; the same key returns the stored response; a different revision and an archived task are refused', async () => {
    const target = await newTask();
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, title: 'Repeated' });
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, title: 'REPEATED' });
    expect(await domainErrorOf(run(target.id, 1, [{ op: 'add_item', checklistName: 'repeated', text: 'x' }]))).toEqual({
      kind: 'validation',
      issues: [{ path: ['ops', 0, 'checklistName'], code: 'ambiguous_checklist' }],
    });

    const idempotencyKey = key();
    const first = await run(target.id, 1, [{ op: 'create_checklist', name: 'New' }], idempotencyKey);
    const second = await run(target.id, 1, [{ op: 'create_checklist', name: 'New' }], idempotencyKey);
    expect(second).toEqual({ response: first.response, replayed: true });
    expect(await checklistsOf(target.id)).toHaveLength(3);
    expect(await used()).toBe(1);

    expect(await domainErrorOf(run(target.id, 1, [{ op: 'create_checklist', name: 'Old' }]))).toEqual({ kind: 'conflict', reason: 'revision' });
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: target.id, expectedRevision: 2 }] }, key());
    expect(await domainErrorOf(run(target.id, 3, [{ op: 'create_checklist', name: 'Archived one' }]))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
  });
});
