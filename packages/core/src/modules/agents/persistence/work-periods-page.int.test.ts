import { activity } from '@physalis/db';
import { createCoreFixture, createUserActor, grantAgentSession, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
  fx = await createCoreFixture(testDb.db, 'Work periods pagination workspace');
});

const NOW = new Date('2026-12-18T12:00:00.000Z');
const HOUR_MS = 3_600_000;
const hours = (count: number) => new Date(NOW.getTime() + count * HOUR_MS);
const key = () => `page-${randomUUID()}`;

type AgentCtx = { workspaceId: string; actorId: string; tokenId: string };

async function connect(name = 'Claude Code') {
  const { connection } = await issueConnection(core, fx.ctx, { name, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }, NOW);
  const ctx: AgentCtx = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
  return { connection, ctx };
}

const createTask = (ctx: AgentCtx, title: string, when: Date) => core.createTask(ctx, { listId: fx.listId, title }, key(), when);

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

describe('[core:work-periods-page] the periods of a connection by page', () => {
  it('[core:work-periods-page] 25 periods with a limit of 20 give 20 and a cursor; the cursor gives the other 5, with no repeat and no next cursor', async () => {
    const { connection, ctx } = await connect();
    for (let index = 0; index < 25; index++) await createTask(ctx, `Task ${String(index)}`, hours(index));

    const first = await core.listWorkPeriods(fx.ctx, connection.id, { limit: 20 }, hours(30));
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();
    const second = await core.listWorkPeriods(fx.ctx, connection.id, { limit: 20, cursor: first.nextCursor }, hours(30));

    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((period) => period.id)).size).toBe(25);
    expect(all.map((period) => period.startedAt)).toEqual(Array.from({ length: 25 }, (_, index) => hours(24 - index).toISOString()));
    expect((await core.listWorkPeriods(fx.ctx, connection.id, {}, hours(30))).items).toHaveLength(20);
  });

  it('[core:work-periods-page] two connections writing interleaved give full pages of only their own periods: the filter holds before the limit', async () => {
    const first = await connect('Interleaved A');
    const second = await connect('Interleaved B');
    for (let index = 0; index < 25; index++) {
      await createTask(first.ctx, `A ${String(index)}`, hours(index * 2));
      await createTask(second.ctx, `B ${String(index)}`, hours(index * 2 + 1));
    }
    await createTask(first.ctx, 'A together', hours(100));
    await createTask(second.ctx, 'B together', hours(100));

    for (const mine of [first, second]) {
      const page = await core.listWorkPeriods(fx.ctx, mine.connection.id, { limit: 20 }, hours(200));
      expect(page.items).toHaveLength(20);
      expect(page.nextCursor).not.toBeNull();
      const rest = await core.listWorkPeriods(fx.ctx, mine.connection.id, { limit: 20, cursor: page.nextCursor }, hours(200));
      expect(rest.items).toHaveLength(6);
      expect(rest.nextCursor).toBeNull();
      const all = [...page.items, ...rest.items];
      expect(new Set(all.map((period) => period.id)).size).toBe(26);
      expect(all.every((period) => period.connectionId === mine.connection.id)).toBe(true);
    }
  });

  it('[core:work-periods-page] a page whose size is exactly the number of periods has no next cursor; a connection without periods gives the empty page', async () => {
    const { connection, ctx } = await connect();
    expect(await core.listWorkPeriods(fx.ctx, connection.id, {}, NOW)).toEqual({ items: [], nextCursor: null });
    for (let index = 0; index < 3; index++) await createTask(ctx, `Task ${String(index)}`, hours(index));

    const page = await core.listWorkPeriods(fx.ctx, connection.id, { limit: 3 }, hours(5));

    expect(page.items).toHaveLength(3);
    expect(page.nextCursor).toBeNull();
  });

  it('[core:work-periods-page] the cursor of another connection, a made-up one and a limit out of range are validation errors on the cursor or the limit', async () => {
    const first = await connect('First');
    const second = await connect('Second');
    for (let index = 0; index < 3; index++) {
      await createTask(first.ctx, `From the first ${String(index)}`, hours(index));
      await createTask(second.ctx, `From the second ${String(index)}`, hours(index));
    }
    const page = await core.listWorkPeriods(fx.ctx, first.connection.id, { limit: 1 }, hours(5));

    expect(await domainErrorOf(core.listWorkPeriods(fx.ctx, second.connection.id, { cursor: page.nextCursor }, hours(5)))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(await domainErrorOf(core.listWorkPeriods(fx.ctx, first.connection.id, { cursor: 'made-up' }, hours(5)))).toMatchObject({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
    expect(await domainErrorOf(core.listWorkPeriods(fx.ctx, first.connection.id, { limit: 0 }, hours(5)))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.listWorkPeriods(fx.ctx, first.connection.id, { limit: 101 }, hours(5)))).toMatchObject({ kind: 'validation' });
  });

  it('[core:work-periods-page] each period brings the connection id and the totals of only the agent\'s writes, in the order of the operations, equal to the ones of its writes', async () => {
    const { connection, ctx } = await connect();
    const first = (await createTask(ctx, 'First', hours(0))).response;
    await createTask(ctx, 'Second', hours(0));
    await core.addAgentComment(ctx, first.id, { bodyMd: 'A comment' }, key(), hours(0));
    await core.updateTask(ctx, { taskId: first.id, expectedRevision: first.revision, changes: { priority: 'high' } }, key(), hours(0));
    await createTask(ctx, 'Only one', hours(2));
    const other = await connect('Other connection');
    await createTask(other.ctx, 'From another connection', hours(0));
    const [period] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, hours(5))).items.slice(1);
    if (period === undefined) throw new Error('the first period is missing');
    await testDb.db.insert(activity).values({ workspaceId: fx.workspaceId, actorId: fx.ctx.actorId, operation: 'create_task', sessionId: period.id });

    const page = await core.listWorkPeriods(fx.ctx, connection.id, {}, hours(5));

    const [latest, earliest] = page.items;
    expect(page.items.map((item) => item.connectionId)).toEqual([connection.id, connection.id]);
    expect(earliest?.totals).toEqual([
      { operation: 'create_task', count: 2 },
      { operation: 'update_task', count: 1 },
      { operation: 'add_comment', count: 1 },
    ]);
    expect(latest?.totals).toEqual([{ operation: 'create_task', count: 1 }]);
    for (const item of page.items) {
      const writes = await core.listSessionWrites(fx.ctx, item.id, {});
      expect([...item.totals].sort((a, b) => a.operation.localeCompare(b.operation))).toEqual(writes.totals);
    }
    expect((await core.getWorkPeriod(fx.ctx, period.id, hours(5))).totals).toEqual(earliest?.totals);
    expect((await core.getWorkPeriod(fx.ctx, period.id, hours(5))).connectionId).toBe(connection.id);
  });
});

describe('[core:work-periods-page] a period without writes', () => {
  it('[core:work-periods-page] a period with no write of the agent has no totals, in the list and in the read', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });

    const page = await core.listWorkPeriods(fx.ctx, grant.tokenId, {}, NOW);

    expect(page.items.map((item) => [item.id, item.totals])).toEqual([[grant.sessionId, []]]);
    expect((await core.getWorkPeriod(fx.ctx, grant.sessionId, NOW)).totals).toEqual([]);
  });
});

describe('[core:connection-created-by] who created the connection', () => {
  it('[core:connection-created-by] the connection brings the person who created it, whoever reads it', async () => {
    const created = await connect('From the owner');
    const { actor: teammate } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Coworker' });
    const teammateCtx = { workspaceId: fx.workspaceId, actorId: teammate.id };
    const byTeammate = await issueConnection(core, teammateCtx, { name: 'From the colleague', scopes: [], places: [{ kind: 'workspace' }] }, NOW);

    const listed = await core.listConnections(teammateCtx, NOW);

    const owner = fx.ctx.actorId;
    expect(created.connection.createdBy.id).toBe(owner);
    expect(byTeammate.connection.createdBy).toEqual({ id: teammate.id, name: 'Coworker' });
    expect(listed.find((connection) => connection.id === created.connection.id)?.createdBy.id).toBe(owner);
    expect(listed.find((connection) => connection.id === byTeammate.connection.id)?.createdBy).toEqual({ id: teammate.id, name: 'Coworker' });
    expect((await core.getConnection(teammateCtx, created.connection.id, NOW)).createdBy).toEqual(created.connection.createdBy);
    expect((await core.getConnection(fx.ctx, byTeammate.connection.id, NOW)).createdBy.name).toBe('Coworker');
  });
});
