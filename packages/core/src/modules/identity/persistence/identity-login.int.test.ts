import { authSessions, userIdentities, users, workspaces, type Database } from '@physalis/db';
import { createUser, createUserIdentity, holdLock, openTestDb, waitFor, waitingSessions, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCore } from '../../../create-core.ts';
import { migrateDatabase } from '../../backup/index.ts';

const NOW = new Date();
let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb({ max: 6 });
});

afterAll(async () => {
  await testDb.dispose();
});

const sub = () => `sub-${randomUUID()}`;
const email = () => `person-${randomUUID()}@example.test`;

async function totals(db: Database) {
  const total = async (table: typeof users | typeof workspaces | typeof authSessions | typeof userIdentities) =>
    (await db.select({ total: count() }).from(table))[0]?.total ?? 0;
  return { users: await total(users), workspaces: await total(workspaces), sessions: await total(authSessions), identities: await total(userIdentities) };
}

async function identitiesOf(db: Database, userId: string) {
  return db
    .select({ subject: userIdentities.subject, email: userIdentities.email, lastUsedAt: userIdentities.lastUsedAt })
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId));
}

describe('[core:identity-links-by-verified-email] the first link through the confirmed email', () => {
  it('[core:identity-links-by-verified-email] a confirmed email (in another case) of an existing user creates the link and the session', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address, locale: 'pt-BR' });
    const subject = sub();

    const result = await core.loginWithIdentity({ provider: 'google', subject, email: `  ${address.toUpperCase()} `, emailVerified: true }, NOW);

    if (result.kind !== 'ok') throw new Error(`refused: ${result.reason}`);
    expect(result.me.user).toMatchObject({ id: user.id, email: address, locale: 'pt-BR' });
    expect(await core.authenticate(result.session.token, NOW)).toEqual(result.me.user);
    expect(await identitiesOf(testDb.db, user.id)).toEqual([{ subject, email: address, lastUsedAt: NOW }]);
  });
});

describe('[core:identity-sub-only-after-link] after the link, only the sub decides', () => {
  it('[core:identity-sub-only-after-link] the same sub with another email, without verification or without email gets in, and the user\'s email does not change', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address });
    const subject = sub();
    await createUserIdentity(testDb.db, { userId: user.id, subject, email: address });
    const other = email();
    const later = new Date(NOW.getTime() + 60_000);

    const changed = await core.loginWithIdentity({ provider: 'google', subject, email: other, emailVerified: false }, later);
    if (changed.kind !== 'ok') throw new Error(`refused: ${changed.reason}`);
    expect(changed.me.user).toMatchObject({ id: user.id, email: address });
    expect(await core.authenticate(changed.session.token, later)).toMatchObject({ id: user.id });
    expect(await identitiesOf(testDb.db, user.id)).toEqual([{ subject, email: other, lastUsedAt: later }]);

    const withoutEmail = await core.loginWithIdentity({ provider: 'google', subject, email: null, emailVerified: false }, later);
    expect(withoutEmail).toMatchObject({ kind: 'ok', me: { user: { id: user.id, email: address } } });
    const [row] = await testDb.db.select({ email: users.email }).from(users).where(eq(users.id, user.id));
    expect(row?.email).toBe(address);
  });
});

describe('[core:identity-second-sub-refused] a second sub does not take over the account', () => {
  it('[core:identity-second-sub-refused] another sub with the email of an already linked user is no_linked_account, without a new row', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address });
    const subject = sub();
    await createUserIdentity(testDb.db, { userId: user.id, subject });
    const before = await totals(testDb.db);

    const result = await core.loginWithIdentity({ provider: 'google', subject: sub(), email: address, emailVerified: true }, NOW);

    expect(result).toEqual({ kind: 'refused', reason: 'no_linked_account' });
    expect(await totals(testDb.db)).toEqual(before);
    expect(await identitiesOf(testDb.db, user.id)).toEqual([expect.objectContaining({ subject })]);
  });
});

describe('[core:identity-unverified-email-refusal] an unconfirmed email does not link', () => {
  it('[core:identity-unverified-email-refusal] email_verified false without a link is refused, without identity nor session', async () => {
    const core = createCore(testDb.db);
    const address = email();
    await createUser(testDb.db, { email: address });
    const before = await totals(testDb.db);

    const result = await core.loginWithIdentity({ provider: 'google', subject: sub(), email: address, emailVerified: false }, NOW);

    expect(result).toEqual({ kind: 'refused', reason: 'email_not_verified' });
    expect(await totals(testDb.db)).toEqual(before);
  });
});

describe('[core:identity-no-account-refusal] Google never creates a user', () => {
  it('[core:identity-no-account-refusal] an unknown or null email is refused and no user, workspace, identity nor session is born', async () => {
    const core = createCore(testDb.db);
    const before = await totals(testDb.db);

    expect(await core.loginWithIdentity({ provider: 'google', subject: sub(), email: email(), emailVerified: true }, NOW)).toEqual({
      kind: 'refused',
      reason: 'no_linked_account',
    });
    expect(await core.loginWithIdentity({ provider: 'google', subject: sub(), email: null, emailVerified: true }, NOW)).toEqual({
      kind: 'refused',
      reason: 'no_linked_account',
    });
    expect(await totals(testDb.db)).toEqual(before);
  });

  it('[core:identity-no-account-refusal] a request outside the contract is validation, writing nothing', async () => {
    const core = createCore(testDb.db);
    const before = await totals(testDb.db);
    await expect(core.loginWithIdentity({ provider: 'google', subject: '', email: email(), emailVerified: true }, NOW)).rejects.toMatchObject({
      error: { kind: 'validation' },
    });
    expect(await totals(testDb.db)).toEqual(before);
  });
});

describe('[core:identity-first-access-closed] without a user, Google does not open first access', () => {
  it('[core:identity-first-access-closed] in a database without a user it is first_access_open and nothing is created', async () => {
    const empty = await openTestDb({ template: 'template0' });
    try {
      await migrateDatabase(empty.connectionString);
      const core = createCore(empty.db);

      const result = await core.loginWithIdentity({ provider: 'google', subject: sub(), email: email(), emailVerified: true }, NOW);

      expect(result).toEqual({ kind: 'refused', reason: 'first_access_open' });
      expect(await totals(empty.db)).toEqual({ users: 0, workspaces: 0, sessions: 0, identities: 0 });
      expect(await core.firstAccessOpen()).toBe(true);
    } finally {
      await empty.dispose();
    }
  });
});

describe('[core:concurrent-identity-link] simultaneous entries', () => {
  it('[core:concurrent-identity-link] two first entries of the same sub at the same time give one identity and two valid sessions', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address });
    const input = { provider: 'google', subject: sub(), email: address, emailVerified: true } as const;

    const results = await Promise.all([core.loginWithIdentity(input, NOW), core.loginWithIdentity(input, NOW)]);

    expect(await identitiesOf(testDb.db, user.id)).toHaveLength(1);
    for (const result of results) {
      if (result.kind !== 'ok') throw new Error(`refused: ${result.reason}`);
      expect(await core.authenticate(result.session.token, NOW)).toMatchObject({ id: user.id });
    }
  });

  it('[core:concurrent-identity-link] whoever loses the race for the same sub waits for the other transaction and gets in through its link', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address });
    const subject = sub();
    const other = await holdLock(testDb.db, (tx) => tx.insert(userIdentities).values({ userId: user.id, provider: 'google', subject, email: address }));
    const pending = core.loginWithIdentity({ provider: 'google', subject, email: address, emailVerified: true }, NOW);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, { timeoutMs: 10_000, description: 'the login waits for the link' });
    await other.release();

    const result = await pending;

    if (result.kind !== 'ok') throw new Error(`refused: ${result.reason}`);
    expect(await core.authenticate(result.session.token, NOW)).toMatchObject({ id: user.id });
    expect(await identitiesOf(testDb.db, user.id)).toEqual([{ subject, email: address, lastUsedAt: NOW }]);
  });

  it('[core:concurrent-identity-link] two different subs of the same user at the same time give one identity and one no_linked_account', async () => {
    const core = createCore(testDb.db);
    const address = email();
    const user = await createUser(testDb.db, { email: address });
    const first = sub();
    const other = await holdLock(testDb.db, (tx) => tx.insert(userIdentities).values({ userId: user.id, provider: 'google', subject: first, email: address }));
    const pending = core.loginWithIdentity({ provider: 'google', subject: sub(), email: address, emailVerified: true }, NOW);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, { timeoutMs: 10_000, description: 'the login waits for the link' });
    await other.release();
    const sessionsBefore = (await totals(testDb.db)).sessions;

    expect(await pending).toEqual({ kind: 'refused', reason: 'no_linked_account' });
    expect(await identitiesOf(testDb.db, user.id)).toEqual([expect.objectContaining({ subject: first })]);
    expect((await totals(testDb.db)).sessions).toBe(sessionsBefore);

    const both = await createUser(testDb.db, { email: email() });
    const results = await Promise.all([
      core.loginWithIdentity({ provider: 'google', subject: sub(), email: both.email, emailVerified: true }, NOW),
      core.loginWithIdentity({ provider: 'google', subject: sub(), email: both.email, emailVerified: true }, NOW),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(['ok', 'refused']);
    expect(results.find((result) => result.kind === 'refused')).toEqual({ kind: 'refused', reason: 'no_linked_account' });
    expect(await identitiesOf(testDb.db, both.id)).toHaveLength(1);
  });
});
