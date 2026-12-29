import { actors, connections } from '@physalis/db';
import { adminActivity, connectionRows, createCoreFixture, idempotencyEntries, issueConnection, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import type { CreateConnectionInput } from '@physalis/contracts';
import { eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Core } from '../../api-core.ts';
import { DomainFailure } from '../domain/errors.ts';
import { createCore } from '../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 40 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Administration workspace');
});

const NOW = new Date('2026-11-08T12:00:00.000Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);
const TRACE_ID = 'a'.repeat(32);

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function adminState() {
  return {
    connections: (await connectionRows(testDb.db)).filter((row) => row.workspaceId === fx.workspaceId),
    agents: await testDb.db.select().from(actors).where(eq(actors.workspaceId, fx.workspaceId)).orderBy(actors.id),
    activity: await adminActivity(testDb.db, fx.workspaceId),
    keys: await idempotencyEntries(testDb.db, fx.workspaceId),
  };
}

async function tablesWithText(text: string): Promise<string[]> {
  const listed = await testDb.db.execute(
    sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );
  const names = z.array(z.object({ table_name: z.string() })).parse(listed.rows);
  const found: string[] = [];
  for (const { table_name: name } of names) {
    const hit = await testDb.db.execute(sql`select 1 from ${sql.identifier(name)} as t where strpos(t::text, ${text}) > 0 limit 1`);
    if (hit.rows.length > 0) found.push(name);
  }
  return found;
}

interface AdminCase {
  readonly operation: string;
  readonly run: (key: string, context?: Record<string, string>) => Promise<{ response: unknown; replayed: boolean }>;
  readonly diverge: (key: string) => Promise<unknown>;
}

type Setup = () => Promise<AdminCase>;

const INPUT: CreateConnectionInput = { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], expiresInDays: 90 };

const CASES: Record<string, Setup> = {
  create_connection: () =>
    Promise.resolve({
      operation: 'create_connection',
      run: (key, context = {}) => core.createConnection({ ...fx.ctx, ...context }, INPUT, key, NOW),
      diverge: (key) => core.createConnection(fx.ctx, { ...INPUT, name: 'Another name' }, key, NOW),
    }),
  update_connection: async () => {
    const { connection } = await issueConnection(core, fx.ctx, INPUT, NOW);
    return {
      operation: 'update_connection',
      run: (key, context = {}) => core.updateConnection({ ...fx.ctx, ...context }, connection.id, { scopes: ['tasks:write', 'docs:write'] }, key, later(2)),
      diverge: (key) => core.updateConnection(fx.ctx, connection.id, { scopes: [] }, key, later(2)),
    };
  },
  revoke_connection: async () => {
    const { connection } = await issueConnection(core, fx.ctx, INPUT, NOW);
    const second = await issueConnection(core, fx.ctx, { ...INPUT, name: 'Other connection' }, NOW);
    return {
      operation: 'revoke_connection',
      run: (key, context = {}) => core.revokeConnection({ ...fx.ctx, ...context }, connection.id, key, later(2)),
      diverge: (key) => core.revokeConnection(fx.ctx, second.connection.id, key, later(2)),
    };
  },
};

describe('repeat, divergent request and simultaneous calls of the administration writes', () => {
  for (const [name, setup] of Object.entries(CASES)) {
    it(`${name}: repeating the key returns the stored response marked as a repeat, with no new effect, even in another trace`, async () => {
      const admin = await setup();
      const first = await admin.run('repeats');
      const state = await adminState();

      const again = await admin.run('repeats', { traceId: 'b'.repeat(32), sessionId: 'another-session' });

      expect(first.replayed).toBe(false);
      expect(again.replayed).toBe(true);
      const stored = name === 'create_connection' ? { connection: z.object({ connection: z.unknown() }).parse(first.response).connection } : first.response;
      expect(again.response).toEqual(stored);
      expect(await adminState()).toEqual(state);
    });

    it(`${name}: the same key with another request is conflict idempotency and changes nothing`, async () => {
      const admin = await setup();
      await admin.run('diverging');
      const state = await adminState();

      expect(await domainErrorOf(admin.diverge('diverging'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
      expect(await adminState()).toEqual(state);
    });

    it(`${name}: 10 simultaneous calls with the same key have a single effect: one runs and the other nine repeat`, async () => {
      const admin = await setup();
      const before = await adminState();

      const results = await Promise.all(Array.from({ length: 10 }, () => admin.run('simultaneous')));

      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(results.filter((result) => result.replayed)).toHaveLength(9);
      const after = await adminState();
      expect(after.activity).toHaveLength(before.activity.length + 1);
      expect(after.keys).toHaveLength(before.keys.length + 1);
      expect(after.connections.length - before.connections.length).toBe(name === 'create_connection' ? 1 : 0);
    });

    it(`${name}: an empty, too long or spaced key is validation idempotencyKey; an agent is forbidden before the key is reserved`, async () => {
      const admin = await setup();
      const state = await adminState();

      for (const key of ['', 'x'.repeat(201), 'with space']) {
        const error = z.object({ kind: z.literal('validation'), issues: z.array(z.object({ path: z.array(z.string()) })) }).parse(await domainErrorOf(admin.run(key)));
        expect(error.issues.map((issue) => issue.path)).toContainEqual(['idempotencyKey']);
      }
      expect(await adminState()).toEqual(state);

      const { connection } = await issueConnection(core, fx.ctx, { ...INPUT, name: 'Of the agent' }, NOW);
      const agentCtx = { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
      const afterToken = await adminState();
      expect(await domainErrorOf(admin.run('from-the-agent', agentCtx))).toEqual({ kind: 'forbidden' });
      expect(await adminState()).toEqual(afterToken);
    });
  }

  it('the same key is valid per operation: used on the creation and on the edit, each one runs its own', async () => {
    const created = await core.createConnection(fx.ctx, INPUT, 'the-same', NOW);
    const edited = await core.updateConnection(fx.ctx, created.response.connection.id, { name: 'Renamed one' }, 'the-same', NOW);

    expect([created.replayed, edited.replayed]).toEqual([false, false]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).map((entry) => entry.operation).sort()).toEqual(['create_connection', 'update_connection']);
  });
});

describe('a repeat is checked before the new request', () => {
  it('update_connection: repeating after the connection was revoked returns the stored summary', async () => {
    const { connection } = await issueConnection(core, fx.ctx, INPUT, NOW);
    const edited = await core.updateConnection(fx.ctx, connection.id, { name: 'Before' }, 'editing', later(1));
    await core.revokeConnection(fx.ctx, connection.id, 'revoke', later(2));

    expect(await core.updateConnection(fx.ctx, connection.id, { name: 'Before' }, 'editing', later(3))).toEqual({ response: edited.response, replayed: true });
  });

  it('revoke_connection: repeating returns the stored summary, with the original revocation date', async () => {
    const { connection } = await issueConnection(core, fx.ctx, INPUT, NOW);
    const revoked = await core.revokeConnection(fx.ctx, connection.id, 'revoke', later(1));

    const again = await core.revokeConnection(fx.ctx, connection.id, 'revoke', later(9));
    const withNewKey = await core.revokeConnection(fx.ctx, connection.id, 'revoke-new-again', later(9));

    expect(revoked.response.revokedAt).toBe(later(1).toISOString());
    expect(again).toEqual({ response: revoked.response, replayed: true });
    expect(withNewKey).toEqual({ response: revoked.response, replayed: false });
  });
});

describe('a failure in the new request undoes everything, including the key', () => {
  it('create_connection with a nonexistent place: nothing is recorded (neither the new agent, nor the key, nor the activity) and the key serves later', async () => {
    const before = await adminState();
    const input: CreateConnectionInput = { ...INPUT, name: 'New agent', places: [{ kind: 'space', id: '019a0000-0000-7000-8000-00000000dead' }] };

    expect(await domainErrorOf(core.createConnection(fx.ctx, input, 'failure', NOW))).toEqual({ kind: 'not_found', resource: 'space' });

    expect(await adminState()).toEqual(before);
    const retry = await core.createConnection(fx.ctx, { ...input, places: [{ kind: 'space', id: fx.spaceId }] }, 'failure', NOW);
    expect(retry.replayed).toBe(false);
  });
});

describe('the plain-text token is never stored or returned in the repeat', () => {
  it('the create_connection repeat brings only the summary of the same connection, without the text, and the key stores only the summary', async () => {
    const first = await core.createConnection(fx.ctx, INPUT, 'text', NOW);
    if (first.replayed) throw new Error('the first execution is not a replay');

    const again = await core.createConnection(fx.ctx, INPUT, 'text', later(1));

    expect(first.response.token).toMatch(/^psp_[A-Za-z0-9_-]{43}$/);
    expect(again.replayed).toBe(true);
    expect(again.response).toEqual({ connection: first.response.connection });
    expect(again.response).not.toHaveProperty('token');
    expect(JSON.stringify(again)).not.toContain(first.response.token);
    const [entry] = await idempotencyEntries(testDb.db, fx.workspaceId);
    expect(entry?.response).toEqual({ connection: first.response.connection });
    expect((await connectionRows(testDb.db)).filter((row) => row.workspaceId === fx.workspaceId)).toHaveLength(1);
  });

  it('with another key another connection is born, with another text', async () => {
    const first = await issueConnection(core, fx.ctx, INPUT, NOW);
    const second = await issueConnection(core, fx.ctx, INPUT, NOW);

    expect(second.token).not.toBe(first.token);
    expect(second.connection.id).not.toBe(first.connection.id);
  });

  it('no database table stores the token text, and the hash is only in connections (idempotency_keys and activity included)', async () => {
    const created = await core.createConnection(fx.ctx, INPUT, 'database', NOW);
    await core.createConnection(fx.ctx, INPUT, 'database', NOW);
    if (created.replayed) throw new Error('the first execution is not a replay');
    const { token } = created.response;
    const hash = createHash('sha256').update(token).digest('hex');

    expect(await tablesWithText(token)).toEqual([]);
    expect(await tablesWithText(token.slice('psp_'.length))).toEqual([]);
    expect(await tablesWithText(hash)).toEqual(['connections']);
    expect(await tablesWithText('psp_')).toEqual([]);
    expect(await tablesWithText('psp_')).toEqual([]);
    const [row] = await testDb.db.select({ hash: connections.tokenHash }).from(connections).where(eq(connections.id, created.response.connection.id));
    expect(row?.hash).toBe(hash);
  });
});

describe('the audit activity of the administration writes', () => {
  it('records each operation with the person, a null item and session, the write trace_id, and the before and after without a secret', async () => {
    const ctx = { ...fx.ctx, traceId: TRACE_ID };
    const created = await core.createConnection(ctx, INPUT, 'k1', NOW);
    const edited = await core.updateConnection(ctx, created.response.connection.id, { scopes: [] }, 'k2', later(1));
    const revoked = await core.revokeConnection(ctx, created.response.connection.id, 'k3', later(3));

    const entries = await adminActivity(testDb.db, fx.workspaceId);

    expect(entries.map((entry) => entry.operation)).toEqual(['create_connection', 'update_connection', 'revoke_connection']);
    for (const entry of entries) {
      expect(entry).toMatchObject({ actorId: fx.actorId, itemId: null, revision: null, traceId: TRACE_ID, sessionId: null });
    }
    expect(entries.map((entry) => ({ before: entry.before, after: entry.after }))).toEqual([
      { before: null, after: created.response.connection },
      { before: created.response.connection, after: edited.response },
      { before: edited.response, after: revoked.response },
    ]);
  });

  it('without a trace in the context (and without a tracer), the trace_id is null; and no activity has a token, a hash or the psp_ prefix', async () => {
    const created = await core.createConnection(fx.ctx, INPUT, 'k1', NOW);
    if (created.replayed) throw new Error('the first execution is not a replay');
    await core.revokeConnection(fx.ctx, created.response.connection.id, 'k2', later(1));

    const entries = await adminActivity(testDb.db, fx.workspaceId);

    expect(entries.map((entry) => entry.traceId)).toEqual([null, null]);
    const dump = JSON.stringify(entries);
    expect(dump).not.toContain(created.response.token);
    expect(dump).not.toContain(createHash('sha256').update(created.response.token).digest('hex'));
    expect(dump).not.toContain('psp_');
    expect(dump).not.toContain('psp_');
    expect(dump).not.toMatch(/token_?hash/i);
  });
});
