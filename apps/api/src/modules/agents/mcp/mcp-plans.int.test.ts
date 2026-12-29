import { GetPlanToolOutput, ProposePlanToolOutput, type Recurrence } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import {
  buildWorld,
  createTaskViaCore,
  endSession,
  grantAgentSession,
  newAgentGrant,
  newReadToken,
  openTestDb,
  sessionUsage,
  taskState,
  type TestDb,
  type World,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { databaseFingerprint } from '../../../../test-kit/db-fingerprint.ts';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';
import { installTracing } from '../../../../test-kit/tracing.ts';

const START = new Date();
const clock = movableClock(START);
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

beforeEach(async () => {
  clock.set(START);
  world = await buildWorld(testDb);
});

const key = () => `plan-${randomUUID()}`;

async function withClient<T>(token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(api.mcpUrl, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

const fresh = (title: string, extra: Record<string, unknown> = {}, listId: string = world.listDirect) =>
  createTaskViaCore(testDb.db, { workspaceId: world.fx.workspaceId, actorId: world.fx.actorId, listId, title, ...extra });

const proposed = (reply: ToolReply) => structured(reply, ProposePlanToolOutput);
const planOf = (reply: ToolReply) => structured(reply, GetPlanToolOutput).plan;
const shapeOf = (reply: ToolReply) => {
  const { code, message, details } = errorOf(reply);
  return { code, message, details };
};
const setPolicy = (spaceId: string, aiPolicy: 'allowed' | 'local_only') => core.setSpaceAiPolicy(world.fx.ctx, spaceId, { aiPolicy }, key());

describe('[mcp:plan-by-real-core] propose_plan and get_plan through the real MCP', () => {
  it('[mcp:plan-by-real-core] each type writes a pending plan (the move with the computed target status); repeating the key returns replayed without a new plan; one key per plan in the work period', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const [first, second] = [await fresh('To move one'), await fresh('To move two')];
    const toArchive = await fresh('To archive');
    const toChange = await fresh('To update');

    await withClient(grant.token, async (mcp) => {
      const move = { kind: 'move', title: 'Move to the folder', taskIds: [first.id, second.id], toListId: world.listInFolder, idempotencyKey: 'move-1' };
      const moved = proposed(await mcp.call('propose_plan', move));
      expect(moved).toMatchObject({ replayed: false, plan: { kind: 'move', state: 'pending', operationCount: 2, tasksOmitted: 0 } });
      expect(moved.plan.tasks.map((entry) => entry.ref)).toEqual([first.ref, second.ref]);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.propose_plan).toBe(1);

      const stored = await core.getPlan(world.fx.ctx, moved.plan.id, clock.now());
      const statuses = await core.getListStatuses(world.fx.ctx, world.listInFolder);
      expect(stored).toMatchObject({ kind: 'move', state: 'pending', title: 'Move to the folder' });
      for (const operation of stored.operations) {
        if (operation.kind !== 'move') throw new Error('should be a move');
        const target = statuses.find((status) => status.id === operation.toStatusId);
        expect(target?.group).toBe('not_started');
        expect(operation).toMatchObject({ fromListId: world.listDirect, toListId: world.listInFolder, expectedRevision: 1 });
      }

      const again = proposed(await mcp.call('propose_plan', move));
      expect(again).toMatchObject({ replayed: true, plan: { id: moved.plan.id } });
      expect(jsonOf(await mcp.call('propose_plan', move))).toContain('"replayed":true');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.propose_plan).toBe(1);

      const archive = proposed(await mcp.call('propose_plan', { kind: 'archive', title: 'Archive one', taskIds: [toArchive.id], idempotencyKey: 'archive-1' }));
      const bulk = proposed(
        await mcp.call('propose_plan', { kind: 'bulk_update', title: 'Raise the priority', taskIds: [toChange.id], changes: { priority: 'high' }, idempotencyKey: 'batch-1' }),
      );
      expect([archive.plan.kind, bulk.plan.kind]).toEqual(['archive', 'bulk_update']);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.propose_plan).toBe(3);

      expect(await taskState(testDb.db, world.fx.workspaceId, first.id)).toMatchObject({ listId: world.listDirect, archivedAt: null });
      expect(await taskState(testDb.db, world.fx.workspaceId, toArchive.id)).toMatchObject({ archivedAt: null });
      expect(await taskState(testDb.db, world.fx.workspaceId, toChange.id)).toMatchObject({ priority: null });
      for (const plan of [moved, archive, bulk]) expect(planOf(await mcp.call('get_plan', { planId: plan.plan.id }))).toMatchObject({ id: plan.plan.id, state: 'pending', outcome: null, decidedAt: null });
    });
  });

  it('[mcp:plan-by-real-core] get_plan shows applied (with the refs of the batch occurrences), rejected and expired; the text states the outcome', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const recurring = await fresh('Recurring', { dueDate: '2026-12-01' });
    const plain = await fresh('Simple');
    const toMove = await fresh('To move');
    const toReject = await fresh('To decline');
    const toExpire = await fresh('To expire');
    await core.setTaskRecurrence(world.fx.ctx, recurring.id, { recurrence: daily }, key(), clock.now());

    await withClient(grant.token, async (mcp) => {
      const closing = proposed(
        await mcp.call('propose_plan', {
          kind: 'bulk_update',
          title: 'Close both',
          taskIds: [recurring.id, plain.id],
          changes: { statusId: world.fx.statusIds.closed },
          idempotencyKey: key(),
        }),
      );
      const moving = proposed(await mcp.call('propose_plan', { kind: 'move', title: 'Move one', taskIds: [toMove.id], toListId: world.listInFolder, idempotencyKey: key() }));
      const rejecting = proposed(await mcp.call('propose_plan', { kind: 'archive', title: 'Archive to decline', taskIds: [toReject.id], idempotencyKey: key() }));
      const expiring = proposed(await mcp.call('propose_plan', { kind: 'archive', title: 'Will expire', taskIds: [toExpire.id], idempotencyKey: key() }));

      const decided = await core.approvePlan(world.fx.ctx, closing.plan.id, key(), clock.now());
      expect(decided.response.changed).toBe(true);
      const applied = await mcp.call('get_plan', { planId: closing.plan.id });
      const outcome = planOf(applied).outcome;
      if (outcome?.kind !== 'applied') throw new Error('should be applied');
      expect(planOf(applied)).toMatchObject({ state: 'applied', decidedAt: clock.now().toISOString() });
      expect(outcome).toMatchObject({ operations: 2, tasks: 2 });
      expect(outcome.spawnedRefs).toHaveLength(1);
      expect(jsonOf(applied)).toContain(`"spawnedRefs":["${String(outcome.spawnedRefs[0])}"]`);
      expect(jsonOf(applied)).toContain('"outcome":{"kind":"applied","operations":2,"tasks":2,');
      expect(await taskState(testDb.db, world.fx.workspaceId, plain.id)).toMatchObject({ statusId: world.fx.statusIds.closed });

      await core.approvePlan(world.fx.ctx, moving.plan.id, key(), clock.now());
      expect(planOf(await mcp.call('get_plan', { planId: moving.plan.id }))).toMatchObject({ state: 'applied', outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } });
      expect(await taskState(testDb.db, world.fx.workspaceId, toMove.id)).toMatchObject({ listId: world.listInFolder });

      await core.rejectPlan(world.fx.ctx, rejecting.plan.id, key(), clock.now());
      const rejected = await mcp.call('get_plan', { planId: rejecting.plan.id });
      expect(planOf(rejected)).toMatchObject({ state: 'rejected', outcome: null });
      expect(jsonOf(rejected)).toContain('"state":"rejected"');
      const { tools } = await mcp.client.listTools();
      expect(tools.find((tool) => tool.name === 'get_plan')?.description).toContain('Rejected and expired: nothing was changed');
      expect(await taskState(testDb.db, world.fx.workspaceId, toReject.id)).toMatchObject({ archivedAt: null });

      clock.set(new Date(START.getTime() + 16 * 60_000));
      const expired = await mcp.call('get_plan', { planId: expiring.plan.id });
      expect(planOf(expired)).toMatchObject({ state: 'expired', outcome: null });
      expect(jsonOf(expired)).toContain('"state":"expired"');
      expect(tools.find((tool) => tool.name === 'get_plan')?.description).toContain('after an expiry, propose a new plan');
    });
  });

  it('[mcp:plan-by-real-core] task edited after the proposal: the approval gives conflict, nothing is applied to any task and get_plan shows the ref that changed with the current revision', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const untouched = await fresh('Does not change');
    const edited = await fresh('Changes later');

    await withClient(grant.token, async (mcp) => {
      const plan = proposed(
        await mcp.call('propose_plan', { kind: 'bulk_update', title: 'Priority', taskIds: [untouched.id, edited.id], changes: { priority: 'urgent' }, idempotencyKey: key() }),
      );
      await core.updateTask(world.fx.ctx, { taskId: edited.id, expectedRevision: 1, changes: { title: 'Changes later, edited' } }, key(), clock.now());

      const decided = await core.approvePlan(world.fx.ctx, plan.plan.id, key(), clock.now());
      expect(decided.response.plan.state).toBe('conflict');

      const reply = await mcp.call('get_plan', { planId: plan.plan.id });
      const outcome = planOf(reply).outcome;
      if (outcome?.kind !== 'conflict') throw new Error('should be in conflict');
      expect(planOf(reply).state).toBe('conflict');
      expect(outcome.tasks).toMatchObject([{ taskId: edited.id, expectedRevision: 1, currentRevision: 2 }]);
      expect(outcome.tasks).toMatchObject([{ ref: edited.ref, expectedRevision: 1, currentRevision: 2, archived: false }]);
      expect(jsonOf(reply)).toContain(`"ref":"${edited.ref}"`);
      const { tools } = await mcp.client.listTools();
      expect(tools.find((tool) => tool.name === 'get_plan')?.description).toContain('nothing was applied, so read the tasks and propose a new plan');
      expect(await taskState(testDb.db, world.fx.workspaceId, untouched.id)).toMatchObject({ priority: null, revision: 1 });
      expect(await taskState(testDb.db, world.fx.workspaceId, edited.id)).toMatchObject({ priority: null });
    });
  });
});

describe('[mcp:plan-isolation] the agent only reaches what the token reaches', () => {
  it('[mcp:plan-isolation] task and destination from another workspace give the same not_found as an id that does not exist, without writing or debiting; a plan that is not one’s own (another workspace or another agent) cannot be read', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const own = await fresh('Mine');
    const strangerGrant = await grantAgentSession(testDb.db, { ctx: world.stranger.fx.ctx, agentActorId: world.stranger.fx.agentActorId, now: clock.now() });
    const strangerPlan = (await core.proposePlan(strangerGrant.ctx, { kind: 'archive', title: 'Plan of B', taskIds: [world.stranger.task.id] }, key(), clock.now())).response;
    const { grant: colleague } = await newAgentGrant(testDb, world, { now: clock.now() });
    const colleaguePlan = (await core.proposePlan(colleague.ctx, { kind: 'archive', title: 'Plan of the colleague', taskIds: [own.id] }, key(), clock.now())).response;
    const nowhere = randomUUID();

    await withClient(grant.token, async (mcp) => {
      const before = await databaseFingerprint(testDb.db.$client);
      const usage = await sessionUsage(testDb.db, grant.sessionId);
      const attempts: [Record<string, unknown>, Record<string, unknown>][] = [
        [{ kind: 'archive', taskIds: [world.stranger.task.id] }, { kind: 'archive', taskIds: [nowhere] }],
        [{ kind: 'move', taskIds: [own.id], toListId: world.stranger.fx.listId }, { kind: 'move', taskIds: [own.id], toListId: nowhere }],
        [{ kind: 'bulk_update', taskIds: [world.stranger.task.id], changes: { priority: 'high' } }, { kind: 'bulk_update', taskIds: [nowhere], changes: { priority: 'high' } }],
      ];
      for (const [foreign, missing] of attempts) {
        const refused = await mcp.call('propose_plan', { title: 'Intrusion', idempotencyKey: key(), ...foreign });
        const absent = await mcp.call('propose_plan', { title: 'Intrusion', idempotencyKey: key(), ...missing });
        expect(shapeOf(refused)).toEqual(shapeOf(absent));
        expect(errorOf(refused).code).toBe('not_found');
      }
      const unknown = shapeOf(await mcp.call('get_plan', { planId: nowhere }));
      for (const planId of [strangerPlan.id, colleaguePlan.id]) {
        const reply = await mcp.call('get_plan', { planId });
        expect(shapeOf(reply)).toEqual(unknown);
        expect(jsonOf(reply)).not.toContain('Plan of B');
      }
      expect(unknown).toMatchObject({ code: 'not_found', details: { resource: 'plan' } });
      expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
      expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
    });
  });

  it('[mcp:plan-isolation] a plan with a target outside the places or in a local_only space is not_found in get_plan; proposing on a task or a destination outside the places is not_found, and in a local_only space forbidden', async () => {
    const inside = await fresh('Inside');
    const outside = await fresh('Outside', {}, world.listInOtherSpace);
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const placesTo = (places: [{ kind: 'workspace' } | { kind: 'space'; id: string }]) => core.updateConnection(world.fx.ctx, grant.tokenId, { places }, key(), clock.now());
    const rooted = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'space', id: world.space } });

    const [fromOutside, moveOutside, moveInside] = await withClient(grant.token, async (mcp) => [
      proposed(await mcp.call('propose_plan', { kind: 'archive', title: 'Archive outside', taskIds: [outside.id], idempotencyKey: key() })),
      proposed(await mcp.call('propose_plan', { kind: 'move', title: 'Move to outside', taskIds: [inside.id], toListId: world.listInOtherSpace, idempotencyKey: key() })),
      proposed(await mcp.call('propose_plan', { kind: 'move', title: 'Move inside', taskIds: [inside.id], toListId: world.listInFolder, idempotencyKey: key() })),
    ]);

    await placesTo([{ kind: 'space', id: world.space }]);
    await withClient(grant.token, async (mcp) => {
      const missing = shapeOf(await mcp.call('get_plan', { planId: randomUUID() }));
      expect(shapeOf(await mcp.call('get_plan', { planId: fromOutside.plan.id }))).toEqual(missing);
      expect(shapeOf(await mcp.call('get_plan', { planId: moveOutside.plan.id }))).toEqual(missing);
      expect(planOf(await mcp.call('get_plan', { planId: moveInside.plan.id }))).toMatchObject({ id: moveInside.plan.id, state: 'pending' });
    });

    await withClient(rooted.grant.token, async (mcp) => {
      const before = await databaseFingerprint(testDb.db.$client);
      const usage = await sessionUsage(testDb.db, rooted.grant.sessionId);
      const onTask = await mcp.call('propose_plan', { kind: 'archive', title: 'Outside the root', taskIds: [outside.id], idempotencyKey: key() });
      const onDestination = await mcp.call('propose_plan', { kind: 'move', title: 'Destination outside the root', taskIds: [inside.id], toListId: world.listInOtherSpace, idempotencyKey: key() });
      const missing = await mcp.call('propose_plan', { kind: 'archive', title: 'Outside the root', taskIds: [randomUUID()], idempotencyKey: key() });
      expect(shapeOf(onTask)).toEqual(shapeOf(missing));
      expect(errorOf(onTask).code).toBe('not_found');
      expect(errorOf(onDestination)).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
      expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
      expect(await sessionUsage(testDb.db, rooted.grant.sessionId)).toEqual(usage);
    });

    await placesTo([{ kind: 'workspace' }]);
    await setPolicy(world.otherSpace, 'local_only');
    await withClient(grant.token, async (mcp) => {
      const missing = shapeOf(await mcp.call('get_plan', { planId: randomUUID() }));
      expect(shapeOf(await mcp.call('get_plan', { planId: fromOutside.plan.id }))).toEqual(missing);
      expect(shapeOf(await mcp.call('get_plan', { planId: moveOutside.plan.id }))).toEqual(missing);
      expect(planOf(await mcp.call('get_plan', { planId: moveInside.plan.id }))).toMatchObject({ state: 'pending' });
      const refused = await mcp.call('propose_plan', { kind: 'archive', title: 'Local only', taskIds: [outside.id], idempotencyKey: key() });
      const toLocal = await mcp.call('propose_plan', { kind: 'move', title: 'To the Local only', taskIds: [inside.id], toListId: world.listInOtherSpace, idempotencyKey: key() });
      expect([errorOf(refused).code, errorOf(toLocal).code]).toEqual(['forbidden', 'forbidden']);
    });
  });
});

describe('[mcp:plan-write-with-session] proposing requires the tasks:write scope; reading does not', () => {
  it('[mcp:plan-write-with-session] a read-only connection or one without tasks:write is forbidden, without writing; a closed work period refuses nothing; get_plan needs no scope', async () => {
    const target = await fresh('Target of the plan');
    const withoutOperation = await newAgentGrant(testDb, world, { now: clock.now(), scopes: ['docs:write'] });
    const reader = await newReadToken(core, world, testDb, undefined, clock.now());
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const args = () => ({ kind: 'archive', title: 'Archive', taskIds: [target.id], idempotencyKey: key() });

    const plan = await withClient(grant.token, async (mcp) => proposed(await mcp.call('propose_plan', args())).plan);

    await withClient(reader.token, async (mcp) => {
      const before = await databaseFingerprint(testDb.db.$client);
      expect(errorOf(await mcp.call('propose_plan', args()))).toMatchObject({ code: 'forbidden', details: { scope: 'tasks:write' } });
      expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
    });

    await withClient(withoutOperation.grant.token, async (mcp) => {
      const usage = await sessionUsage(testDb.db, withoutOperation.grant.sessionId);
      expect(errorOf(await mcp.call('propose_plan', args()))).toMatchObject({ code: 'forbidden', details: { scope: 'tasks:write' } });
      expect(await sessionUsage(testDb.db, withoutOperation.grant.sessionId)).toEqual(usage);
    });

    await endSession(core, world.fx.ctx, grant.sessionId, clock.now());
    await withClient(grant.token, async (mcp) => {
      expect(proposed(await mcp.call('propose_plan', args())).replayed).toBe(false);
      expect(planOf(await mcp.call('get_plan', { planId: plan.id }))).toMatchObject({ id: plan.id });
    });
  });
});

describe('[mcp:plan-spans-no-content] spans and logs of the two tools', () => {
  it('[mcp:plan-spans-no-content] the plan title, the task titles and refs and the key do not appear in a span, event, link, status or log', async () => {
    const tracing = installTracing();
    try {
      const planTitle = 'Title confidential of the plan Zephyr';
      const taskTitle = 'Title confidential of the task Orion';
      const idempotencyKey = 'key-confidential-of-the-plan-Altair';
      const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
      const target = await fresh(taskTitle);
      const secrets = [planTitle, taskTitle, idempotencyKey, target.ref, grant.token, `Bearer ${grant.token}`];

      const planId = await withClient(grant.token, async (mcp) => {
        const reply = await mcp.call('propose_plan', { kind: 'archive', title: planTitle, taskIds: [target.id], idempotencyKey });
        const id = proposed(reply).plan.id;
        expect(jsonOf(reply)).toContain(planTitle);
        expect(jsonOf(reply)).toContain(target.ref);
        expect(planOf(await mcp.call('get_plan', { planId: id })).title).toBe(planTitle);
        await mcp.call('propose_plan', { kind: 'archive', title: planTitle, taskIds: [world.stranger.task.id], idempotencyKey: `${idempotencyKey}-2` });
        await mcp.call('propose_plan', { kind: 'move', title: planTitle, taskIds: [target.id], idempotencyKey: `${idempotencyKey}-3` });
        await mcp.call('get_plan', { planId: randomUUID() });
        return id;
      });

      const toolSpans = tracing.spansNamed('mcp_tool.call');
      expect(toolSpans.map((span) => span.attributes['mcp.tool.name'])).toEqual(['propose_plan', 'get_plan', 'propose_plan', 'propose_plan', 'get_plan']);
      const everything = [...tracing.spans().map((span) => tracing.exported(span)), api.logs.text()].join('\n');
      for (const secret of secrets) expect(everything).not.toContain(secret);
      expect(planId).toMatch(/^[0-9a-f-]{36}$/);
      for (const span of toolSpans) {
        expect(Object.keys(span.attributes).sort()).toEqual(
          expect.arrayContaining(['feature', 'mcp.tool.description_sha256', 'mcp.tool.name', 'session_id', 'workspace_id']),
        );
      }
    } finally {
      await tracing.dispose();
    }
  });
});
