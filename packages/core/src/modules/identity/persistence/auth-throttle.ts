import { authThrottle, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  blockedSeconds,
  registerFailure,
  THROTTLE_STALE_MS,
  throttleKeyHash,
  type AuthThrottle,
  type ThrottleScope,
} from '../domain/throttle.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const THROTTLE_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

const STATE_COLUMNS = {
  failures: authThrottle.failures,
  windowStart: authThrottle.windowStart,
  blockedUntil: authThrottle.blockedUntil,
};

const StoredRow = z.object({ failures: z.number().int(), windowStart: z.date(), blockedUntil: z.date().nullable(), inserted: z.boolean() });

function rowOf(scope: ThrottleScope, keyHash: string) {
  return and(eq(authThrottle.scope, scope), eq(authThrottle.keyHash, keyHash));
}

async function removeStale(tx: Transaction, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - THROTTLE_STALE_MS);
  await tx.execute(sql`
    delete from auth_throttle
    where (scope, key_hash) in (
      select scope, key_hash from auth_throttle where updated_at < ${cutoff.toISOString()}::timestamptz for update skip locked
    )`);
}

export async function throttleBlockedFor(db: Database, scope: ThrottleScope, key: string, now: Date): Promise<number | null> {
  return withSpan(SPAN_NAMES.authThrottle, THROTTLE_SPAN, async () => {
    const [row] = await inTransaction(db, (tx) => tx.select(STATE_COLUMNS).from(authThrottle).where(rowOf(scope, throttleKeyHash(key))));
    return blockedSeconds(row ?? null, now);
  });
}

export async function throttleFail(db: Database, scope: ThrottleScope, key: string, now: Date): Promise<boolean> {
  return withSpan(SPAN_NAMES.authThrottle, THROTTLE_SPAN, () =>
    inTransaction(db, async (tx) => {
      await removeStale(tx, now);
      const keyHash = throttleKeyHash(key);
      const first = registerFailure(null, now);
      const [row] = await tx
        .insert(authThrottle)
        .values({ scope, keyHash, ...first.state, updatedAt: now })
        .onConflictDoUpdate({ target: [authThrottle.scope, authThrottle.keyHash], set: { scope } })
        .returning({ ...STATE_COLUMNS, inserted: sql<boolean>`xmax = 0` });
      const stored = StoredRow.parse(row);
      if (stored.inserted) return first.blocked;
      const next = registerFailure(stored, now);
      await tx
        .update(authThrottle)
        .set({ ...next.state, updatedAt: now })
        .where(rowOf(scope, keyHash));
      return next.blocked;
    }),
  );
}

export async function throttleClear(db: Database, scope: ThrottleScope, key: string): Promise<void> {
  await withSpan(SPAN_NAMES.authThrottle, THROTTLE_SPAN, () =>
    inTransaction(db, (tx) => tx.delete(authThrottle).where(rowOf(scope, throttleKeyHash(key)))),
  );
}

export function createAuthThrottle(db: Database): AuthThrottle {
  return {
    blockedFor: (scope, key, now) => throttleBlockedFor(db, scope, key, now),
    fail: (scope, key, now) => throttleFail(db, scope, key, now),
    clear: (scope, key) => throttleClear(db, scope, key),
  };
}
