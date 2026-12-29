import { authThrottle, type Database } from '@physalis/db';
import { openTestDb, type TestDb } from '@physalis/testing';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { THROTTLE_STALE_MS } from '../domain/throttle.ts';
import { openCore } from '../../../create-core.ts';
import { createAuthThrottle } from './auth-throttle.ts';

const START = new Date('2026-11-12T12:00:00.000Z');
const at = (ms: number) => new Date(START.getTime() + ms);

let testDb: TestDb;
let db: Database;

beforeAll(async () => {
  testDb = await openTestDb({ max: 12 });
  db = testDb.db;
});

afterAll(async () => {
  await testDb.dispose();
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const allRows = () => db.select().from(authThrottle);

describe('[core:persisted-attempt-limit] the attempt limit in the database', () => {
  it('[core:persisted-attempt-limit] the count and the block survive closing and reopening the core, and the Retry-After goes down with the clock', async () => {
    const email = `persisted-${crypto.randomUUID()}@example.test`;
    const first = openCore(testDb.connectionString, { max: 2 });
    const blockedEarly: (number | null)[] = [];
    try {
      for (let i = 0; i < 3; i += 1) expect(await first.core.throttle.fail('login', email, START)).toBe(false);
      blockedEarly.push(await first.core.throttle.blockedFor('login', email, START));
    } finally {
      await first.close();
    }

    const second = openCore(testDb.connectionString, { max: 2 });
    try {
      expect(await second.core.throttle.fail('login', email, at(1000))).toBe(false);
      expect(await second.core.throttle.fail('login', email, at(2000))).toBe(true);
      expect(blockedEarly).toEqual([null]);
      expect(await second.core.throttle.blockedFor('login', email, at(2000))).toBe(300);
      expect(await second.core.throttle.blockedFor('login', email, at(122_000))).toBe(180);
      expect(await second.core.throttle.blockedFor('login', email, at(301_500))).toBe(1);
      expect(await second.core.throttle.blockedFor('login', email, at(302_000))).toBeNull();
      expect(await second.core.throttle.blockedFor('password_change', email, at(2000))).toBeNull();
    } finally {
      await second.close();
    }
  });

  it('[core:persisted-attempt-limit] no row stores the email: the key is the sha256 in hexadecimal', async () => {
    const email = `secret-${crypto.randomUUID()}@example.test`;
    const throttle = createAuthThrottle(db);

    await throttle.fail('login', email, START);

    const rows = await allRows();
    expect(JSON.stringify(rows)).not.toContain(email);
    expect(JSON.stringify(rows)).not.toContain(email.split('@')[0]);
    const mine = rows.filter((row) => row.keyHash === sha256(email));
    expect(mine).toEqual([{ scope: 'login', keyHash: sha256(email), failures: 1, windowStart: START, blockedUntil: null, updatedAt: START }]);
  });

  it('[core:persisted-attempt-limit] a success deletes the row, and the count restarts from zero', async () => {
    const key = crypto.randomUUID();
    const throttle = createAuthThrottle(db);
    for (let i = 0; i < 4; i += 1) await throttle.fail('password_change', key, START);

    await throttle.clear('password_change', key);

    expect(await db.select().from(authThrottle).where(eq(authThrottle.keyHash, sha256(key)))).toEqual([]);
    expect(await throttle.fail('password_change', key, at(1000))).toBe(false);
    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.keyHash, sha256(key)));
    expect(row?.failures).toBe(1);
  });

  it('[core:persisted-attempt-limit] after the 15-minute window, the next failure counts 1 again', async () => {
    const key = crypto.randomUUID();
    const throttle = createAuthThrottle(db);
    for (let i = 0; i < 4; i += 1) await throttle.fail('bootstrap', key, START);

    expect(await throttle.fail('bootstrap', key, at(15 * 60_000))).toBe(false);

    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.keyHash, sha256(key)));
    expect(row).toMatchObject({ failures: 1, windowStart: at(15 * 60_000), blockedUntil: null });
  });

  it('[core:persisted-attempt-limit] a failure takes along the rows idle for more than a day', async () => {
    const old = crypto.randomUUID();
    const recent = crypto.randomUUID();
    const throttle = createAuthThrottle(db);
    await throttle.fail('login', old, START);
    await throttle.fail('login', recent, at(60_000));

    await throttle.fail('login', crypto.randomUUID(), at(THROTTLE_STALE_MS + 1000));

    const hashes = (await allRows()).map((row) => row.keyHash);
    expect(hashes).not.toContain(sha256(old));
    expect(hashes).toContain(sha256(recent));
  });
});

describe('[core:concurrent-limit] parallel failures', () => {
  it('[core:concurrent-limit] ten parallel failures of the same key count ten, losing none', async () => {
    const key = `parallel-${crypto.randomUUID()}@example.test`;
    const throttle = createAuthThrottle(db);

    const results = await Promise.all(Array.from({ length: 10 }, () => throttle.fail('login', key, START)));

    const [row] = await db.select().from(authThrottle).where(eq(authThrottle.keyHash, sha256(key)));
    expect(row?.failures).toBe(10);
    expect(results.filter(Boolean)).toHaveLength(6);
    expect(await throttle.blockedFor('login', key, START)).toBe(300);
  });
});
