import {
  catchPostgresError,
  createAgentActor,
  createWorkspace,
  expectPostgresRefusal,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, idempotencyKeys, refCounters } from './schema/index.ts';

let testDb: TestDb;
let a: { workspaceId: string; actorId: string; itemId: string };
let b: { workspaceId: string; actorId: string; itemId: string };

async function createScope(name: string): Promise<{ workspaceId: string; actorId: string; itemId: string }> {
  const workspace = await createWorkspace(testDb.db, { name });
  const actor = await createAgentActor(testDb.db, { workspaceId: workspace.id });
  const item = await insertItemRow(testDb.db, { workspaceId: workspace.id, authorActorId: actor.id });
  return { workspaceId: workspace.id, actorId: actor.id, itemId: item.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createScope('A');
  b = await createScope('B');
});

afterAll(async () => {
  await testDb.dispose();
});

async function logActivity(overrides: Partial<typeof activity.$inferInsert> = {}) {
  const [row] = await testDb.db
    .insert(activity)
    .values({ workspaceId: a.workspaceId, actorId: a.actorId, operation: 'create_task', itemId: a.itemId, ...overrides })
    .returning();
  if (!row) throw new Error('activity not stored');
  return row;
}

describe('[db:activity-append-only] activity', () => {
  it('records the activity with before, after, revision and trace_id, and returns the JSON as it was stored', async () => {
    const row = await logActivity({
      before: null,
      after: { title: 'New task', labels: ['a', 'b'] },
      revision: 1,
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
    });
    expect(row).toMatchObject({
      workspaceId: a.workspaceId,
      operation: 'create_task',
      before: null,
      after: { title: 'New task', labels: ['a', 'b'] },
      revision: 1,
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      compensatedActivityId: null,
    });
  });

  it('[db:activity-append-only] refuses UPDATE and leaves the row as it was', async () => {
    const row = await logActivity({ after: { v: 1 } });
    const error = await expectPostgresRefusal(
      testDb.db.update(activity).set({ after: { v: 2 } }).where(eq(activity.id, row.id)),
      { code: PG_ERROR.restrictViolation },
    );
    expect(error.message).toContain('UPDATE');
    const [still] = await testDb.db.select().from(activity).where(eq(activity.id, row.id));
    expect(still?.after).toEqual({ v: 1 });
  });

  it('[db:activity-append-only] refuses DELETE and the row stays there', async () => {
    const row = await logActivity();
    const error = await expectPostgresRefusal(testDb.db.delete(activity).where(eq(activity.id, row.id)), {
      code: PG_ERROR.restrictViolation,
    });
    expect(error.message).toContain('DELETE');
    const still = await testDb.db.select({ id: activity.id }).from(activity).where(eq(activity.id, row.id));
    expect(still).toHaveLength(1);
  });

  it('[db:activity-append-only] refuses TRUNCATE, also through cascade', async () => {
    const row = await logActivity();
    await expectPostgresRefusal(testDb.db.execute(sql`TRUNCATE activity`), { code: '0A000' });
    const error = await expectPostgresRefusal(testDb.db.execute(sql`TRUNCATE activity, chat_task_edits, chat_doc_actions, chat_doc_edits, chat_structure_actions`), {
      code: PG_ERROR.restrictViolation,
    });
    expect(error.message).toContain('TRUNCATE');
    await expectPostgresRefusal(testDb.db.execute(sql`TRUNCATE activity CASCADE`), { code: PG_ERROR.restrictViolation });
    const still = await testDb.db.select({ id: activity.id }).from(activity).where(eq(activity.id, row.id));
    expect(still).toHaveLength(1);
  });

  it('[db:activity-append-only] the refusal holds inside a transaction, which is rolled back in full', async () => {
    const row = await logActivity({ operation: 'before' });
    await catchPostgresError(
      testDb.db.transaction(async (tx) => {
        await tx.insert(activity).values({ workspaceId: a.workspaceId, actorId: a.actorId, operation: 'inside-the-tx' });
        await tx.update(activity).set({ operation: 'after' }).where(eq(activity.id, row.id));
      }),
    );
    const operations = await testDb.db.select({ operation: activity.operation }).from(activity);
    expect(operations.map((r) => r.operation)).not.toContain('inside-the-tx');
    expect(operations.map((r) => r.operation)).toContain('before');
  });

  it('accepts an activity that compensates another from the same workspace, and refuses one from another workspace', async () => {
    const original = await logActivity({ operation: 'update_task' });
    const compensation = await logActivity({ operation: 'undo', compensatedActivityId: original.id });
    expect(compensation.compensatedActivityId).toBe(original.id);

    await expectPostgresRefusal(
      testDb.db.insert(activity).values({
        workspaceId: b.workspaceId,
        actorId: b.actorId,
        operation: 'undo',
        compensatedActivityId: original.id,
      }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'activity_compensated_fk' },
    );
  });

  it('[db:single-compensation] refuses the second compensation of the same activity, also inside a transaction, and accepts compensations of different activities', async () => {
    const original = await logActivity({ operation: 'update_task' });
    const other = await logActivity({ operation: 'update_task' });
    const first = await logActivity({ operation: 'undo_session', compensatedActivityId: original.id });
    await logActivity({ operation: 'undo_session', compensatedActivityId: other.id });

    await expectPostgresRefusal(logActivity({ operation: 'undo_session', compensatedActivityId: original.id }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'activity_compensated_unique_idx',
    });
    const error = await catchPostgresError(
      testDb.db.transaction(async (tx) => {
        await tx.insert(activity).values({ workspaceId: a.workspaceId, actorId: a.actorId, operation: 'second-attempt', itemId: a.itemId });
        await tx
          .insert(activity)
          .values({ workspaceId: a.workspaceId, actorId: a.actorId, operation: 'undo_session', compensatedActivityId: original.id });
      }),
    );
    expect(error.code).toBe(PG_ERROR.uniqueViolation);
    const compensations = await testDb.db
      .select({ id: activity.id })
      .from(activity)
      .where(eq(activity.compensatedActivityId, original.id));
    expect(compensations).toEqual([{ id: first.id }]);
    const leftovers = await testDb.db.select({ id: activity.id }).from(activity).where(eq(activity.operation, 'second-attempt'));
    expect(leftovers).toEqual([]);
  });

  it('[db:cross-workspace] refuses an actor and an item from another workspace in the activity', async () => {
    await expectPostgresRefusal(logActivity({ actorId: b.actorId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'activity_actor_fk',
    });
    await expectPostgresRefusal(logActivity({ itemId: b.itemId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'activity_item_fk',
    });
  });

  it('accepts an activity without an item (a container operation) and refuses an empty operation, revision 0 and a trace_id outside the format', async () => {
    const row = await logActivity({ itemId: null, operation: 'create_space' });
    expect(row.itemId).toBeNull();
    await expectPostgresRefusal(logActivity({ operation: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'activity_operation_check',
    });
    await expectPostgresRefusal(logActivity({ revision: 0 }), {
      code: PG_ERROR.checkViolation,
      constraint: 'activity_revision_check',
    });
    for (const traceId of ['abc', '4BF92F3577B34DA6A3CE929D0E0E4736', 'zzf92f3577b34da6a3ce929d0e0e4736']) {
      await expectPostgresRefusal(logActivity({ traceId }), {
        code: PG_ERROR.checkViolation,
        constraint: 'activity_trace_id_check',
      });
    }
  });
});

describe('idempotency_keys', () => {
  const base = (key = 'key-1') => ({
    workspaceId: a.workspaceId,
    actorId: a.actorId,
    operation: 'create_task',
    key,
    requestHash: 'hash-of-the-request',
    response: { id: 'x', ref: 'TASK-1', revision: 1 },
  });

  it('stores the compact response and returns it unchanged', async () => {
    const [row] = await testDb.db.insert(idempotencyKeys).values(base()).returning();
    expect(row).toMatchObject({ requestHash: 'hash-of-the-request', response: { id: 'x', ref: 'TASK-1', revision: 1 } });
  });

  it('refuses the same key for the same workspace, actor and operation', async () => {
    await testDb.db.insert(idempotencyKeys).values(base('key-repeated'));
    await expectPostgresRefusal(testDb.db.insert(idempotencyKeys).values(base('key-repeated')), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'idempotency_keys_pkey',
    });
  });

  it('accepts the same key in another operation, another actor or another workspace', async () => {
    const otherActor = await createAgentActor(testDb.db, { workspaceId: a.workspaceId, name: 'Another agent' });
    await testDb.db.insert(idempotencyKeys).values([
      base('multi-key'),
      { ...base('multi-key'), operation: 'update_task' },
      { ...base('multi-key'), actorId: otherActor.id },
      { ...base('multi-key'), workspaceId: b.workspaceId, actorId: b.actorId },
    ]);
    const total = await testDb.db
      .select({ key: idempotencyKeys.key })
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, 'multi-key'));
    expect(total).toHaveLength(4);
  });

  it('[db:cross-workspace] refuses an actor from another workspace', async () => {
    await expectPostgresRefusal(testDb.db.insert(idempotencyKeys).values({ ...base(), key: 'key-2', actorId: b.actorId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'idempotency_keys_actor_fk',
    });
  });

  it('refuses an empty operation, key and hash', async () => {
    await expectPostgresRefusal(testDb.db.insert(idempotencyKeys).values({ ...base(), key: 'key-3', operation: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'idempotency_keys_operation_check',
    });
    await expectPostgresRefusal(testDb.db.insert(idempotencyKeys).values({ ...base(), key: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'idempotency_keys_key_check',
    });
    await expectPostgresRefusal(testDb.db.insert(idempotencyKeys).values({ ...base(), key: 'key-4', requestHash: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'idempotency_keys_request_hash_check',
    });
  });

  it('the response is required', async () => {
    const error = await catchPostgresError(
      testDb.db.execute(
        sql`INSERT INTO idempotency_keys (workspace_id, actor_id, operation, key, request_hash) VALUES (${a.workspaceId}, ${a.actorId}, 'x', 'no-response', 'h')`,
      ),
    );
    expect(error.code).toBe(PG_ERROR.notNullViolation);
  });
});

describe('ref_counters', () => {
  it('starts at number 1 and is unique per workspace and prefix', async () => {
    const [counter] = await testDb.db
      .insert(refCounters)
      .values({ workspaceId: a.workspaceId, prefix: 'TASK' })
      .returning();
    expect(counter?.nextNumber).toBe(1);

    await expectPostgresRefusal(testDb.db.insert(refCounters).values({ workspaceId: a.workspaceId, prefix: 'TASK' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'ref_counters_pkey',
    });
    await testDb.db.insert(refCounters).values([
      { workspaceId: a.workspaceId, prefix: 'DOC' },
      { workspaceId: b.workspaceId, prefix: 'TASK' },
    ]);
  });

  it('refuses a prefix outside the pattern and a next number below 1', async () => {
    for (const prefix of ['task', '1TASK', 'TASK-', '']) {
      await expectPostgresRefusal(testDb.db.insert(refCounters).values({ workspaceId: a.workspaceId, prefix }), {
        code: PG_ERROR.checkViolation,
        constraint: 'ref_counters_prefix_check',
      });
    }
    await expectPostgresRefusal(
      testDb.db.insert(refCounters).values({ workspaceId: a.workspaceId, prefix: 'ZERO', nextNumber: 0 }),
      { code: PG_ERROR.checkViolation, constraint: 'ref_counters_next_number_check' },
    );
  });

  it('the counter only exists for a workspace that exists', async () => {
    await expectPostgresRefusal(
      testDb.db.insert(refCounters).values({ workspaceId: '019a0000-0000-7000-8000-00000000dead', prefix: 'TASK' }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'ref_counters_workspace_fk' },
    );
  });
});
