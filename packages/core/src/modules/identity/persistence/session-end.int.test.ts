import { openTestDb, TEST_USER_PASSWORD, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const DEV_EMAIL = 'dev@physalis.local';
const T0 = new Date('2026-11-11T12:00:00.000Z');
const later = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

let testDb: TestDb;
let core: Core;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

async function signIn(password: string, now = T0): Promise<string> {
  const result = await core.login({ email: DEV_EMAIL, password }, now);
  if (result === null) throw new Error('the login should succeed');
  return result.session.token;
}

describe('[core:ended-session-does-not-open] token of an ended session does not open', () => {
  it('[core:ended-session-does-not-open] after logout, the token does not open (neither right after, nor days later), and the person\'s other session stays open', async () => {
    const closing = await signIn(TEST_USER_PASSWORD);
    const other = await signIn(TEST_USER_PASSWORD);
    expect(await core.authenticate(closing, later(1))).not.toBeNull();

    await core.logout(closing, later(2));

    expect(await core.authenticate(closing, later(2))).toBeNull();
    expect(await core.authenticate(closing, later(60 * 24 * 7))).toBeNull();
    await core.logout(closing, later(3));
    expect(await core.authenticate(closing, later(3))).toBeNull();
    expect((await core.authenticate(other, later(3)))?.email).toBe(DEV_EMAIL);
  });

  it('[core:ended-session-does-not-open] changing the password closes all the open sessions: the old tokens do not open, the old password does not get in, and the new one opens a new session', async () => {
    const first = await signIn(TEST_USER_PASSWORD);
    const second = await signIn(TEST_USER_PASSWORD);
    const newPassword = `New-${randomBytes(18).toString('base64url')}`;

    expect((await core.setPassword(DEV_EMAIL, newPassword, later(5)))?.sessions).toBeGreaterThanOrEqual(2);

    for (const token of [first, second]) {
      expect(await core.authenticate(token, later(5))).toBeNull();
      expect(await core.authenticate(token, later(60))).toBeNull();
    }
    expect(await core.login({ email: DEV_EMAIL, password: TEST_USER_PASSWORD }, later(6))).toBeNull();
    const fresh = await signIn(newPassword, later(6));
    expect(fresh).not.toBe(first);
    expect((await core.authenticate(fresh, later(7)))?.email).toBe(DEV_EMAIL);
    expect(await core.authenticate(first, later(7))).toBeNull();
  });
});
