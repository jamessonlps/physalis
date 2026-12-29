import { agentSessions } from '@physalis/db';
import { createCoreFixture, issueConnection, openTestDb, workspaceSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Work periods workspace');
});

const NOW = new Date('2026-12-18T12:00:00.000Z');
const at = (minutes: number, seconds = 0) => new Date(NOW.getTime() + minutes * 60_000 + seconds * 1000);
const key = () => `period-${randomUUID()}`;

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function connect(name = 'Claude Code') {
  const { connection } = await issueConnection(core, fx.ctx, { name, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }, NOW);
  return { connection, ctx: { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id } };
}

const createTask = (ctx: { workspaceId: string; actorId: string; tokenId: string }, title: string, when: Date) =>
  core.createTask(ctx, { listId: fx.listId, title }, key(), when);

describe('[core:work-periods] the periods of a connection', () => {
  it('[core:work-periods] the first write opens a period; writes less than 30 minutes apart stay in it, the one at 30 minutes opens another and closes the first at its expiry', async () => {
    const { connection, ctx } = await connect();

    await createTask(ctx, 'First', at(0));
    await createTask(ctx, 'Second', at(29, 59));
    await createTask(ctx, 'Third', at(59, 59));

    const periods = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(61))).items;
    expect(periods).toHaveLength(2);
    const [second, first] = periods;
    expect(first).toMatchObject({ name: 'Claude Code', agent: connection.agent, state: 'closed', startedAt: at(0).toISOString(), lastWriteAt: at(29, 59).toISOString(), endedAt: at(59, 59).toISOString() });
    expect(second).toMatchObject({ state: 'open', startedAt: at(59, 59).toISOString(), lastWriteAt: at(59, 59).toISOString(), endedAt: null });
    expect(await core.getWorkPeriod(fx.ctx, second?.id ?? '', at(61))).toEqual(second);
  });

  it('[core:work-periods] an open period goes closed 30 minutes after its last write, with no write; the summary of the connection follows it', async () => {
    const { connection, ctx } = await connect();
    await createTask(ctx, 'Only one', at(0));

    expect((await core.listWorkPeriods(fx.ctx, connection.id, {}, at(29, 59))).items[0]?.state).toBe('open');
    expect((await core.listWorkPeriods(fx.ctx, connection.id, {}, at(30))).items[0]?.state).toBe('closed');
    expect((await core.getConnection(fx.ctx, connection.id, at(30))).openPeriod).toBeNull();
  });

  it('[core:work-periods] each connection has its own periods, at the same time; the listing is only of the connection asked', async () => {
    const first = await connect('First');
    const second = await connect('Second');
    await createTask(first.ctx, 'From the first', at(0));
    await createTask(second.ctx, 'From the second', at(1));

    const ofFirst = (await core.listWorkPeriods(fx.ctx, first.connection.id, {}, at(2))).items;
    const ofSecond = (await core.listWorkPeriods(fx.ctx, second.connection.id, {}, at(2))).items;
    expect(ofFirst.map((period) => period.agent.id)).toEqual([first.connection.agent.id]);
    expect(ofSecond.map((period) => period.agent.id)).toEqual([second.connection.agent.id]);
    expect(ofFirst[0]?.id).not.toBe(ofSecond[0]?.id);
  });

  it('[core:work-periods] 8 simultaneous first writes of a connection fall in one single period', async () => {
    const { connection, ctx } = await connect();

    await Promise.all(Array.from({ length: 8 }, (_, index) => createTask(ctx, `Simultaneous ${String(index)}`, at(0))));

    expect((await core.listWorkPeriods(fx.ctx, connection.id, {}, at(1))).items).toHaveLength(1);
  });

  it('[core:work-periods] a connection or period from another workspace is not_found; an agent reads no period: forbidden', async () => {
    const { connection, ctx } = await connect();
    await createTask(ctx, 'One item', at(0));
    const [period] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(1))).items;
    const other = await createCoreFixture(testDb.db, 'Another workspace of work periods');

    expect(await domainErrorOf(core.listWorkPeriods(other.ctx, connection.id, {}, at(1)))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await domainErrorOf(core.listWorkPeriods(fx.ctx, 'connection', {}, at(1)))).toEqual({ kind: 'not_found', resource: 'connection' });
    expect(await domainErrorOf(core.getWorkPeriod(other.ctx, period?.id ?? '', at(1)))).toEqual({ kind: 'not_found', resource: 'agent_session' });
    expect(await domainErrorOf(core.listWorkPeriods(ctx, connection.id, {}, at(1)))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.getWorkPeriod(ctx, period?.id ?? '', at(1)))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:work-period-undo] undoing a period', () => {
  it('[core:work-period-undo] the undo of the open period archives what it created and closes it in the same transaction; the next write opens another', async () => {
    const { connection, ctx } = await connect();
    const first = (await createTask(ctx, 'First', at(0))).response;
    const second = (await createTask(ctx, 'Second', at(1))).response;
    const [open] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(2))).items;
    if (open === undefined) throw new Error('the period is missing');

    const preview = await core.previewUndoAgentSession(fx.ctx, open.id);
    expect(preview.items.map((item) => item.effect)).toEqual(['archive', 'archive']);
    expect((await core.getWorkPeriod(fx.ctx, open.id, at(2))).state).toBe('open');

    const { response } = await core.undoAgentSession(fx.ctx, open.id, key(), at(3));

    expect(response.items.map((item) => [item.itemId, item.effect]).sort()).toEqual([[first.id, 'archive'], [second.id, 'archive']].sort());
    expect((await core.getTask(fx.ctx, first.id)).archivedAt).not.toBeNull();
    expect((await core.getTask(fx.ctx, second.id)).archivedAt).not.toBeNull();
    expect(await core.getWorkPeriod(fx.ctx, open.id, at(3))).toMatchObject({ state: 'closed', endedAt: at(3).toISOString() });

    await createTask(ctx, 'After the undo', at(4));
    const periods = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(5))).items;
    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({ state: 'open', startedAt: at(4).toISOString() });
  });

  it('[core:work-period-undo] a period that went idle ends at its expiry when undone; the same key repeats with no new effect', async () => {
    const { connection, ctx } = await connect();
    await createTask(ctx, 'Forgotten', at(0));
    const [period] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(1))).items;
    if (period === undefined) throw new Error('the period is missing');
    const undoKey = key();

    const first = await core.undoAgentSession(fx.ctx, period.id, undoKey, at(90));
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const again = await core.undoAgentSession(fx.ctx, period.id, undoKey, at(91));

    const [row] = await testDb.db.select({ endedAt: agentSessions.endedAt }).from(agentSessions).where(eq(agentSessions.id, period.id));
    expect(row?.endedAt?.toISOString()).toBe(at(30).toISOString());
    expect(again).toEqual({ ...first, replayed: true });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
  });

  it('[core:work-period-undo] an agent does not undo a period, even its own: forbidden, and the period stays open', async () => {
    const { connection, ctx } = await connect();
    await createTask(ctx, 'Mine', at(0));
    const [period] = (await core.listWorkPeriods(fx.ctx, connection.id, {}, at(1))).items;

    expect(await domainErrorOf(core.undoAgentSession(ctx, period?.id ?? '', key(), at(2)))).toEqual({ kind: 'forbidden' });
    expect((await core.getWorkPeriod(fx.ctx, period?.id ?? '', at(2))).state).toBe('open');
  });
});
