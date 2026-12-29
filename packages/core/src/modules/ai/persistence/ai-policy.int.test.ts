import { AI_POLICIES, type SetSpaceAiPolicyInput } from '@physalis/contracts';
import { AI_POLICIES as DB_AI_POLICIES, activity, idempotencyKeys, spaces } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  issueConnection,
  openTestDb,
  sessionUsage,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'AI policy workspace');
});

const key = () => randomUUID();

async function policyActivities(workspaceId = fx.workspaceId) {
  return testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, 'set_space_ai_policy')))
    .orderBy(asc(activity.id));
}

describe('AI policy of the space', () => {
  it('[ai:space-policy] the contract and the database have the same policy values', () => {
    expect([...AI_POLICIES]).toEqual([...DB_AI_POLICIES]);
  });

  it('[ai:space-policy] the policy persists, the `activity` keeps before and after, and a repeat returns the stored response', async () => {
    const first = key();
    const written = await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, first);
    expect(written).toEqual({ response: { spaceId: fx.spaceId, name: 'Test space', aiPolicy: 'local_only' }, replayed: false });
    const [row] = await testDb.db.select({ aiPolicy: spaces.aiPolicy }).from(spaces).where(eq(spaces.id, fx.spaceId));
    expect(row?.aiPolicy).toBe('local_only');
    expect(await policyActivities()).toEqual([
      {
        operation: 'set_space_ai_policy',
        itemId: null,
        actorId: fx.actorId,
        before: { spaceId: fx.spaceId, aiPolicy: 'allowed' },
        after: { spaceId: fx.spaceId, aiPolicy: 'local_only' },
        revision: null,
        sessionId: null,
      },
    ]);

    const replay = await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, first);
    expect(replay).toEqual({ response: written.response, replayed: true });
    expect(await policyActivities()).toHaveLength(1);

    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'allowed' }, first))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    const back = await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'allowed' }, key());
    expect(back.response.aiPolicy).toBe('allowed');
    expect((await policyActivities()).map((entry) => [entry.before, entry.after])).toEqual([
      [{ spaceId: fx.spaceId, aiPolicy: 'allowed' }, { spaceId: fx.spaceId, aiPolicy: 'local_only' }],
      [{ spaceId: fx.spaceId, aiPolicy: 'local_only' }, { spaceId: fx.spaceId, aiPolicy: 'allowed' }],
    ]);
  });

  it('[ai:space-policy] a value equal to the current one does not write `activity`, only the response with the key', async () => {
    const result = await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'allowed' }, key());
    expect(result).toEqual({ response: { spaceId: fx.spaceId, name: 'Test space', aiPolicy: 'allowed' }, replayed: false });
    expect(await policyActivities()).toEqual([]);
    const [keys] = await testDb.db.select({ total: count() }).from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'set_space_ai_policy')));
    expect(keys?.total).toBe(1);
  });

  it('[ai:space-policy] agent is forbidden (without reserving the key), a space from another workspace, archived or non-existent is not_found, and an invalid request is validation', async () => {
    const agentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(core.setSpaceAiPolicy(agentCtx, fx.spaceId, { aiPolicy: 'local_only' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.setSpaceAiPolicy({ workspaceId: fx.workspaceId, actorId: randomUUID() }, fx.spaceId, { aiPolicy: 'local_only' }, key()))).toEqual({ kind: 'forbidden' });

    const other = await createCoreFixture(testDb.db, 'Outside workspace');
    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, other.spaceId, { aiPolicy: 'local_only' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, randomUUID(), { aiPolicy: 'local_only' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });
    const archived = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Archived', position: 'a9' });
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, archived.id));
    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, archived.id, { aiPolicy: 'local_only' }, key()))).toEqual({ kind: 'not_found', resource: 'space' });

    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, 'not-a-uuid', { aiPolicy: 'local_only' }, key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['spaceId'] }] });
    expect(await domainErrorOf(core.setSpaceAiPolicy(fx.ctx, fx.spaceId, z.custom<SetSpaceAiPolicyInput>().parse({ aiPolicy: 'everything' }), key()))).toMatchObject({ kind: 'validation', issues: [{ path: ['aiPolicy'] }] });
    expect(await policyActivities()).toEqual([]);
    expect(await policyActivities(other.workspaceId)).toEqual([]);
  });

  it('[ai:space-policy] `getAiPolicies` lists the non-archived spaces by position and id, for the person and for the agent', async () => {
    const second = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Second', position: 'a1' });
    const archived = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Archived', position: 'a2' });
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, archived.id));
    await core.setSpaceAiPolicy(fx.ctx, second.id, { aiPolicy: 'local_only' }, key());

    const expected = {
      spaces: [
        { spaceId: fx.spaceId, name: 'Test space', aiPolicy: 'allowed' },
        { spaceId: second.id, name: 'Second', aiPolicy: 'local_only' },
      ],
    };
    expect(await core.getAiPolicies(fx.ctx)).toEqual(expected);
    expect(await core.getAiPolicies({ workspaceId: fx.workspaceId, actorId: fx.agentActorId })).toEqual(expected);
    expect(await domainErrorOf(core.getAiPolicies({ workspaceId: fx.workspaceId, actorId: randomUUID() }))).toEqual({ kind: 'forbidden' });
  });

  it('[ai:space-policy] the lists of a `local_only` space, direct and in folders, leave the reads of a workspace token as the policy changes, and come back with `allowed`; the person keeps seeing them', async () => {
    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private', position: 'a1' });
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id });
    const direct = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id, name: 'Direct' })).list;
    const inFolder = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id, folderId: folder.id, name: 'In the folder' })).list;
    const { connection } = await issueConnection(core, fx.ctx, { name: 'Reading of the policy', scopes: [], places: [{ kind: 'workspace' }] });
    const token = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
    const listsOf = async (ctx: Parameters<ApiCore['listHierarchyInScope']>[0]) =>
      (await core.listHierarchyInScope(ctx)).nodes.filter((node) => node.kind === 'list').map((node) => node.id);
    const mine = [fx.listId, direct.id, inFolder.id].sort();
    expect((await listsOf(token)).sort()).toEqual(mine);

    await core.setSpaceAiPolicy(fx.ctx, privateSpace.id, { aiPolicy: 'local_only' }, key());
    expect(await listsOf(token)).toEqual([fx.listId]);
    expect((await listsOf(fx.ctx)).sort()).toEqual(mine);
    for (const listId of [direct.id, inFolder.id]) {
      expect(await domainErrorOf(core.findTasks(token, { today: '2026-11-23', listIds: [listId] }))).toEqual({ kind: 'not_found', resource: 'list' });
      expect((await core.findTasks(fx.ctx, { today: '2026-11-23', listIds: [listId] })).total).toBe(0);
    }

    await core.setSpaceAiPolicy(fx.ctx, privateSpace.id, { aiPolicy: 'allowed' }, key());
    expect((await listsOf(token)).sort()).toEqual(mine);
    expect(await domainErrorOf(core.listHierarchyInScope({ workspaceId: fx.workspaceId, actorId: randomUUID() }))).toEqual({ kind: 'forbidden' });
  });
});

describe('`local_only` space and the writes of the agent', () => {
  it('[ai:space-policy] the agent gets forbidden on writes to the `local_only` space (and the not_found of the task it only comments), without charging the quota, and writes again when the policy goes back to `allowed`', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Task private' });
    const { ctx, sessionId } = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const writes = () => [
      () => core.createFolder(ctx, { spaceId: fx.spaceId, name: 'Folder from the agent' }, key()),
      () => core.createList(ctx, { spaceId: fx.spaceId, name: 'Agent list' }, key()),
      () => core.createTask(ctx, { listId: fx.listId, title: 'Task from the agent' }, key()),
      () => core.updateTask(ctx, { taskId: task.id, expectedRevision: task.revision, changes: { priority: 'high' } }, key()),
      () => core.addAgentComment(ctx, task.id, { bodyMd: 'Comment from the agent' }, key()),
    ];
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());

    const [comment, ...written] = writes().reverse();
    for (const write of written) expect(await domainErrorOf(write())).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(comment?.() ?? Promise.resolve())).toEqual({ kind: 'not_found', resource: 'task' });
    const { used } = await sessionUsage(testDb.db, sessionId);
    expect(Object.values(used).every((count) => count === 0)).toBe(true);

    await expect(core.createSpace(ctx, { name: 'Brand new space from the agent' }, key())).resolves.toMatchObject({ replayed: false });

    const open = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Open', position: 'a1' });
    await expect(core.createFolder(ctx, { spaceId: open.id, name: 'Folder from the agent' }, key())).resolves.toMatchObject({ replayed: false });

    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'allowed' }, key());
    for (const write of writes()) await expect(write()).resolves.toBeDefined();
  });
});
