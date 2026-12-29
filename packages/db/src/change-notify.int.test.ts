import { EVENTS_CHANNEL, EVENTS_NOTIFY_MAX_BYTES } from '@physalis/contracts';
import {
  createContentScope,
  createMutationPlan,
  expectPostgresRefusal,
  insertNotificationRow,
  openNotifyListener,
  openTestDb,
  PG_ERROR,
  type ContentScope,
  type NotifyListener,
  type TestDb,
} from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from './migrate.ts';
import { activity, mutationPlans } from './schema/index.ts';

let testDb: TestDb;
let scope: ContentScope;
let other: ContentScope;
let listener: NotifyListener;

beforeAll(async () => {
  testDb = await openTestDb();
  scope = await createContentScope(testDb.db);
  other = await createContentScope(testDb.db);
  listener = await openNotifyListener(testDb.connectionString, EVENTS_CHANNEL);
});

afterAll(async () => {
  await listener.close();
  await testDb.dispose();
});

beforeEach(() => {
  listener.clear();
});

function received(): Record<string, unknown>[] {
  return listener.payloads.map((text): Record<string, unknown> => {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('payload outside the format');
    return Object.fromEntries(Object.entries(parsed));
  });
}

async function insertActivity(
  scopeOf: ContentScope,
  db: Pick<TestDb['db'], 'insert'> = testDb.db,
  fields: Partial<typeof activity.$inferInsert> = {},
): Promise<string> {
  const [row] = await db
    .insert(activity)
    .values({ workspaceId: scopeOf.workspaceId, actorId: scopeOf.actorId, operation: 'create_task', ...fields })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('INSERT without a row');
  return row.id;
}

async function insertPlan(scopeOf: ContentScope): Promise<string> {
  const { plan } = await createMutationPlan(testDb.db, {
    workspaceId: scopeOf.workspaceId,
    agentActorId: scopeOf.agentId,
    sessionId: scopeOf.sessionId,
  });
  return plan.id;
}

describe('[db:notify-after-commit] trigger notifications', () => {
  it('[db:notify-after-commit] nothing arrives before the commit: the notice goes out afterwards, in commit order', async () => {
    let inside = '';
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let opened = (): void => {};
    const open = new Promise<void>((resolve) => {
      opened = resolve;
    });
    const transaction = testDb.db.transaction(async (tx) => {
      inside = await insertActivity(scope, tx);
      opened();
      await gate;
    });
    await open;
    const committed = await insertActivity(scope);
    await listener.waitForCount(1);
    expect(received().map((notice) => notice['id'])).toEqual([committed]);
    release();
    await transaction;
    await listener.waitForCount(2);
    expect(received().map((notice) => notice['id'])).toEqual([committed, inside]);
  });

  it('[db:notify-after-commit] a rollback sends no notice', async () => {
    await expect(
      testDb.db.transaction(async (tx) => {
        await insertActivity(scope, tx);
        tx.rollback();
      }),
    ).rejects.toThrow();
    const kept = await insertActivity(scope);
    await listener.waitForCount(1);
    expect(received().map((notice) => notice['id'])).toEqual([kept]);
  });

  it('[db:notify-after-commit] each INSERT into activity, notifications and mutation_plans sends one notice, with the kind and the row id', async () => {
    const activityId = await insertActivity(scope);
    const planId = await insertPlan(scope);
    const notification = await insertNotificationRow(testDb.db, {
      workspaceId: scope.workspaceId,
      recipientActorId: scope.actorId,
      itemId: scope.taskId,
      reminderId: scope.reminderId,
    });
    await listener.waitForCount(3);
    expect(received()).toEqual([
      { v: 1, ws: scope.workspaceId, kind: 'activity', id: activityId },
      { v: 1, ws: scope.workspaceId, kind: 'plan', id: planId },
      { v: 1, ws: scope.workspaceId, kind: 'notification', id: notification.id, to: scope.actorId },
    ]);
  });

  it('[db:notify-after-commit] the plan sends a notice when its state changes, and not when another column changes', async () => {
    const planId = await insertPlan(scope);
    await listener.waitForCount(1);
    listener.clear();
    await testDb.db.update(mutationPlans).set({ title: 'Another title' }).where(eq(mutationPlans.id, planId));
    await testDb.db
      .update(mutationPlans)
      .set({ state: 'rejected', decidedAt: sql`now()`, decidedByActorId: scope.actorId })
      .where(eq(mutationPlans.id, planId));
    await listener.waitForCount(1);
    const marker = await insertActivity(scope);
    await listener.waitForCount(2);
    expect(received()).toEqual([
      { v: 1, ws: scope.workspaceId, kind: 'plan', id: planId },
      { v: 1, ws: scope.workspaceId, kind: 'activity', id: marker },
    ]);
  });

  it('[db:notify-after-commit] the payload carries only the contract\'s keys, with no content, and fits comfortably in NOTIFY', async () => {
    const secret = 'content-secret-9f3a';
    await insertActivity(scope, testDb.db, {
      operation: `op-${secret}`,
      before: { title: secret },
      after: { title: secret, description_md: secret },
    });
    await listener.waitForCount(1);
    const [text] = listener.payloads;
    expect(text).toBeDefined();
    expect(text).not.toContain(secret);
    expect(Object.keys(received()[0] ?? {}).sort()).toEqual(['id', 'kind', 'v', 'ws']);
    expect(Buffer.byteLength(text ?? '')).toBeLessThan(EVENTS_NOTIFY_MAX_BYTES / 10);
  });

  it('[db:notify-after-commit] the notice\'s ws is the row\'s workspace, with two workspaces', async () => {
    const first = await insertActivity(scope);
    const second = await insertActivity(other);
    await listener.waitForCount(2);
    expect(received()).toEqual([
      { v: 1, ws: scope.workspaceId, kind: 'activity', id: first },
      { v: 1, ws: other.workspaceId, kind: 'activity', id: second },
    ]);
  });

  it('[db:notify-after-commit] running the migration again has no effect: no duplicate trigger and no extra notice', async () => {
    const triggers = () =>
      testDb.pool.query<{ total: string }>(`SELECT count(*) AS total FROM pg_trigger WHERE tgname LIKE '%\\_notify\\_%' AND NOT tgisinternal`);
    const before = await triggers();
    expect(Number(before.rows[0]?.total)).toBe(4);
    await migrate(testDb);
    const after = await triggers();
    expect(after.rows[0]?.total).toBe(before.rows[0]?.total);
    const marker = await insertActivity(scope);
    await listener.waitForCount(1);
    expect(received().map((notice) => notice['id'])).toEqual([marker]);
  });

  it('[db:notify-after-commit] activity remains insert-only', async () => {
    const id = await insertActivity(scope);
    await expectPostgresRefusal(testDb.db.update(activity).set({ operation: 'another' }).where(eq(activity.id, id)), {
      code: PG_ERROR.restrictViolation,
    });
  });
});
