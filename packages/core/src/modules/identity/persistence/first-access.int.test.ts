import { activity, actors, authSessions, users, workspaceMembers, workspaces, type Database } from '@physalis/db';
import { holdLock, openTestDb, waitFor, waitingSessions, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { count } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCore } from '../../../create-core.ts';
import { lockFirstAccess } from './first-access.ts';
import { migrateDatabase } from '../../backup/index.ts';

const NOW = new Date();
const opened: TestDb[] = [];

async function emptyDb(): Promise<TestDb> {
  const testDb = await openTestDb({ template: 'template0', max: 6 });
  opened.push(testDb);
  await migrateDatabase(testDb.connectionString);
  return testDb;
}

afterAll(async () => {
  await Promise.all(opened.map((testDb) => testDb.dispose()));
});

const input = () => ({
  name: ' Ana Lima ',
  email: ` Ana-${crypto.randomUUID()}@Example.TEST`,
  password: `Password-${randomBytes(18).toString('base64url')}`,
  workspaceName: 'Home',
  timezone: 'Europe/Lisbon',
});

async function totals(db: Database) {
  const total = async (table: typeof users | typeof workspaces | typeof workspaceMembers | typeof actors | typeof activity | typeof authSessions) =>
    (await db.select({ total: count() }).from(table))[0]?.total ?? 0;
  return {
    users: await total(users),
    workspaces: await total(workspaces),
    members: await total(workspaceMembers),
    actors: await total(actors),
    activity: await total(activity),
    sessions: await total(authSessions),
  };
}

describe('[core:first-access-once] the first account through the screen', () => {
  let testDb: TestDb;
  beforeAll(async () => {
    testDb = await emptyDb();
  });

  it('[core:first-access-once] in an empty database it creates account, workspace, actor and session, with the requested time zone', async () => {
    const core = createCore(testDb.db);
    const request = input();
    expect(await core.firstAccessOpen()).toBe(true);

    const result = await core.firstAccess(request, NOW);

    const email = request.email.trim().toLowerCase();
    expect(result?.me.user).toMatchObject({ email, timezone: 'Europe/Lisbon' });
    expect(result?.me.workspaces).toMatchObject([{ name: 'Home', role: 'owner', actor: { name: 'Ana Lima' } }]);
    expect(result?.me.workspaces).toHaveLength(1);
    expect(await core.authenticate(result?.session.token ?? '', NOW)).toEqual(result?.me.user);
    expect(await core.login({ email, password: request.password }, NOW)).not.toBeNull();
    const created = await totals(testDb.db);
    expect(created).toEqual({ users: 1, workspaces: 1, members: 1, actors: 1, activity: 1, sessions: 2 });
    expect(await core.firstAccessOpen()).toBe(false);
  });

  it('[core:first-access-once] the second request is refused (null) and nothing is created', async () => {
    const core = createCore(testDb.db);
    const before = await totals(testDb.db);

    expect(await core.firstAccess(input(), NOW)).toBeNull();

    expect(await totals(testDb.db)).toEqual(before);
  });

  it('[core:first-access-once] an invalid request is validation, without creating anything', async () => {
    const empty = await emptyDb();
    const core = createCore(empty.db);

    await expect(core.firstAccess({ ...input(), timezone: '+03:00' }, NOW)).rejects.toThrow('invalid request: timezone');
    expect(await core.firstAccessOpen()).toBe(true);
  });
});

describe('[core:first-access-once] race and database with data', () => {
  it('[core:first-access-once] two simultaneous requests create only one account', async () => {
    const testDb = await emptyDb();
    const core = createCore(testDb.db);
    const held = await holdLock(testDb.db, lockFirstAccess);
    const both = Promise.all([core.firstAccess(input(), NOW), core.firstAccess(input(), NOW)]);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 2, { timeoutMs: 20_000, intervalMs: 20 });

    await held.release();
    const results = await both;

    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect(await totals(testDb.db)).toMatchObject({ users: 1, workspaces: 1, actors: 1, sessions: 1 });
  });

  it('[core:first-access-once] in a database with the seed, closed', async () => {
    const seeded = await openTestDb();
    opened.push(seeded);
    const core = createCore(seeded.db);
    const before = await totals(seeded.db);

    expect(await core.firstAccessOpen()).toBe(false);
    expect(await core.firstAccess(input(), NOW)).toBeNull();
    expect(await totals(seeded.db)).toEqual(before);
  });
});

describe('[core:first-access-locale] the language of the first account', () => {
  it.each([
    { asked: 'pt-BR' as const, stored: 'pt-BR' },
    { asked: 'en' as const, stored: 'en' },
    { asked: undefined, stored: 'en' },
  ])('[core:first-access-locale] asked $asked, it writes $stored', async ({ asked, stored }) => {
    const testDb = await emptyDb();
    const core = createCore(testDb.db);

    const result = await core.firstAccess({ ...input(), ...(asked === undefined ? {} : { locale: asked }) }, NOW);

    expect(result?.me.user.locale).toBe(stored);
    expect(await testDb.db.select({ locale: users.locale }).from(users)).toEqual([{ locale: stored }]);
    expect((await core.authenticate(result?.session.token ?? '', NOW))?.locale).toBe(stored);
  });
});
