import { WorkspaceId, type DomainError } from '@physalis/contracts';
import { activity, actors, users, workspaceMembers, workspaces, type Database } from '@physalis/db';
import { createWorkspace, openTestDb, TEST_USER_PASSWORD, type TestDb } from '@physalis/testing';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createAccount } from './create-account.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const PASSWORD = 'a-real-long-password';
const DEV_EMAIL = 'dev@physalis.local';

let testDb: TestDb;
let db: Database;

beforeAll(async () => {
  testDb = await openTestDb();
  db = testDb.db;
});

afterAll(async () => {
  await testDb.dispose();
});

const newEmail = () => `person-${crypto.randomUUID()}@example.test`;
const input = (email = newEmail()) => ({ email, displayName: 'Real Person', workspaceName: 'Home for real', password: PASSWORD });

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function tableCounts() {
  const total = async (table: typeof users | typeof workspaces | typeof workspaceMembers | typeof actors | typeof activity) => {
    const [row] = await db.select({ total: count() }).from(table);
    return row?.total ?? 0;
  };
  return {
    users: await total(users),
    workspaces: await total(workspaces),
    members: await total(workspaceMembers),
    actors: await total(actors),
    activity: await total(activity),
  };
}

describe('[core:create-account] the real account', () => {
  it('[core:create-account] the created account signs in through the core login, with the password and the normalized email', async () => {
    const core = createCore(db);
    const email = `  Person.Real-${crypto.randomUUID()}@Example.TEST `;

    const created = await core.createAccount({ ...input(), email });

    expect(created.email).toBe(email.trim().toLowerCase());
    expect(await core.login({ email: created.email, password: 'wrong-password-quite-long' }, NOW)).toBeNull();
    const login = await core.login({ email: email.toUpperCase().trim(), password: PASSWORD }, NOW);
    expect(login?.me.user).toMatchObject({ id: created.userId, email: created.email });
    const [row] = await db.select({ passwordHash: users.passwordHash, timezone: users.timezone, locale: users.locale }).from(users).where(eq(users.id, created.userId));
    expect(row?.passwordHash).toMatch(/^scrypt\$v1\$[\w-]{22}\$[\w-]{86}$/);
    expect(row?.passwordHash).not.toContain(PASSWORD);
    expect(row?.timezone).toBe('America/Sao_Paulo');
    expect(row?.locale).toBe('en');
  });

  it('[core:create-account] the /me lists only the new workspace, with the person as owner and their actor', async () => {
    const core = createCore(db);

    const created = await core.createAccount({ ...input(), displayName: 'Ana Souza', workspaceName: 'Studio of Ana' });

    const login = await core.login({ email: created.email, password: PASSWORD }, NOW);
    expect(login?.me.workspaces).toEqual([
      { id: created.workspaceId, name: 'Studio of Ana', role: 'owner', actor: { id: created.actorId, name: 'Ana Souza' } },
    ]);
    expect(await core.listWorkspaces(created.userId)).toEqual(login?.me.workspaces);
    expect(await core.resolveActor(created.userId, created.workspaceId)).toBe(created.actorId);
  });

  it('[core:create-account] the new workspace has a user actor and an owner member linked to the user, and no fictitious data', async () => {
    const created = await createCore(db).createAccount(input());

    const memberRows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.workspaceId, created.workspaceId));
    const actorRows = await db.select().from(actors).where(eq(actors.workspaceId, created.workspaceId));
    expect(memberRows).toEqual([expect.objectContaining({ userId: created.userId, role: 'owner' })]);
    expect(actorRows).toEqual([expect.objectContaining({ id: created.actorId, kind: 'user', userId: created.userId, name: 'Real Person' })]);
    const hierarchy = await createCore(db).getHierarchy({ workspaceId: created.workspaceId, actorId: created.actorId });
    expect(hierarchy).toEqual(expect.objectContaining({ spaces: [] }));
  });

  it('[core:create-account] writes a create_account activity with the new actor, without item, without trace and without the email nor the password', async () => {
    const created = await createCore(db).createAccount(input());

    const rows = await db.select().from(activity).where(eq(activity.workspaceId, created.workspaceId));
    expect(rows).toEqual([
      expect.objectContaining({
        actorId: created.actorId,
        operation: 'create_account',
        itemId: null,
        before: null,
        after: { userId: created.userId, workspaceId: created.workspaceId },
        revision: null,
        traceId: null,
        sessionId: null,
      }),
    ]);
    expect(JSON.stringify(rows)).not.toContain(created.email);
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  });

  it.each([
    ['a short password', { password: 'short' }, 'password'],
    ['a password that is too long', { password: 'a'.repeat(1025) }, 'password'],
    ['an email without an at sign', { email: 'no-at-sign' }, 'email'],
    ['an empty name', { displayName: '   ' }, 'displayName'],
    ['a name that is too long', { displayName: 'a'.repeat(201) }, 'displayName'],
    ['an empty workspace', { workspaceName: '' }, 'workspaceName'],
    ['a workspace that is too long', { workspaceName: 'a'.repeat(201) }, 'workspaceName'],
  ])('[core:create-account] %s is validation on the field, and nothing is written', async (_name, override, field) => {
    const before = await tableCounts();

    const error = await domainErrorOf(createAccount(db, { ...input(), ...override }));

    expect(error).toEqual({ kind: 'validation', issues: [expect.objectContaining({ path: [field] })] });
    expect(await tableCounts()).toEqual(before);
  });

  it('[core:create-account] the workspace name and the person\'s name lose their edge spaces, like the structure names', async () => {
    const created = await createCore(db).createAccount({ ...input(), displayName: '  Bia  ', workspaceName: '  Home of Bia  ' });

    const [workspace] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, created.workspaceId));
    const [actor] = await db.select({ name: actors.name }).from(actors).where(eq(actors.id, created.actorId));
    expect([workspace?.name, actor?.name]).toEqual(['Home of Bia', 'Bia']);
  });

  it('[core:create-account] if something fails in the middle, nothing is written: the transaction undoes the user, workspace and member', async () => {
    await db.execute(sql`create function fail_on_actor_insert() returns trigger language plpgsql as $$ begin raise exception 'actor refused on purpose' using errcode = 'P0001'; end $$`);
    await db.execute(sql`create trigger fail_on_actor_insert before insert on actors for each row execute function fail_on_actor_insert()`);
    const before = await tableCounts();
    const email = newEmail();
    try {
      await expect(createAccount(db, input(email))).rejects.toBeInstanceOf(PersistenceError);
    } finally {
      await db.execute(sql`drop trigger fail_on_actor_insert on actors`);
      await db.execute(sql`drop function fail_on_actor_insert()`);
    }

    expect(await tableCounts()).toEqual(before);
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
    expect(user).toBeUndefined();
  });
});

describe('[core:create-account-duplicate-email] email that already has an account', () => {
  it('[core:create-account-duplicate-email] the second createAccount with the same email is refused (also with another case), and nothing from the second attempt stays written', async () => {
    const core = createCore(db);
    const first = await core.createAccount(input());
    const before = await tableCounts();

    const error = await domainErrorOf(
      core.createAccount({ email: first.email.toUpperCase(), displayName: 'Other Person', workspaceName: 'Another workspace', password: 'another-very-long-password' }),
    );

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['email'], code: 'email_taken' }] });
    expect(await tableCounts()).toEqual(before);
    expect(await db.select().from(workspaces).where(eq(workspaces.name, 'Another workspace'))).toEqual([]);
    expect(await core.login({ email: first.email, password: PASSWORD }, NOW)).not.toBeNull();
    expect(await core.login({ email: first.email, password: 'another-very-long-password' }, NOW)).toBeNull();
  });

  it('[core:create-account-duplicate-email] the email of the seed user is also refused, without touching its password', async () => {
    const core = createCore(db);
    const before = await tableCounts();

    const error = await domainErrorOf(core.createAccount(input(DEV_EMAIL)));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['email'], code: 'email_taken' }] });
    expect(await tableCounts()).toEqual(before);
    expect(await core.login({ email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW)).not.toBeNull();
  });

  it('[core:create-account-duplicate-email] two requests at the same time with the same email: one creates, the other is refused, and only one account remains', async () => {
    const core = createCore(db);
    const email = newEmail();

    const results = await Promise.allSettled([core.createAccount(input(email)), core.createAccount(input(email))]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((result) => result.status === 'rejected');
    expect(refused?.status === 'rejected' && refused.reason instanceof DomainFailure && refused.reason.error).toEqual({
      kind: 'validation',
      issues: [{ path: ['email'], code: 'email_taken' }],
    });
    const [total] = await db.select({ total: count() }).from(users).where(eq(users.email, email));
    expect(total?.total).toBe(1);
  });
});

describe('[core:create-account-isolated] the new account does not see the seed, nor the seed see it', () => {
  it('[core:create-account-isolated] the seed\'s workspaces do not appear for the new account, nor its own for the seed user, and no actor crosses', async () => {
    const core = createCore(db);
    const dev = await core.login({ email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW);
    if (dev === null) throw new Error('the dev user login should succeed');
    const seedWorkspaces = dev.me.workspaces;
    expect(seedWorkspaces.length).toBeGreaterThan(0);

    const created = await core.createAccount(input());

    const mine = await core.listWorkspaces(created.userId);
    expect(mine.map((workspace) => workspace.id)).toEqual([created.workspaceId]);
    expect((await core.listWorkspaces(dev.me.user.id)).map((workspace) => workspace.id)).toEqual(seedWorkspaces.map((workspace) => workspace.id));
    for (const seeded of seedWorkspaces) {
      expect(await core.resolveActor(created.userId, WorkspaceId.parse(seeded.id))).toBeNull();
      const readSeed = await domainErrorOf(core.getHierarchy({ workspaceId: seeded.id, actorId: created.actorId }));
      expect(['forbidden', 'not_found']).toContain(readSeed.kind);
      if (seeded.actor !== null) {
        const readMine = await domainErrorOf(core.getHierarchy({ workspaceId: created.workspaceId, actorId: seeded.actor.id }));
        expect(['forbidden', 'not_found']).toContain(readMine.kind);
      }
    }
    expect(await core.resolveActor(dev.me.user.id, created.workspaceId)).toBeNull();
  });

  it('[core:create-account-isolated] two new accounts do not see each other either', async () => {
    const core = createCore(db);
    const [first, second] = [await core.createAccount(input()), await core.createAccount(input())];

    expect(await core.resolveActor(first.userId, second.workspaceId)).toBeNull();
    expect(await core.resolveActor(second.userId, first.workspaceId)).toBeNull();
    expect((await core.listWorkspaces(first.userId)).map((workspace) => workspace.id)).toEqual([first.workspaceId]);
  });

  it('[core:create-account-isolated] creating does not change the workspaces that already existed', async () => {
    const existing = await createWorkspace(db, { name: 'Already existed' });
    const before = await db.select().from(workspaces).where(eq(workspaces.id, existing.id));

    await createCore(db).createAccount(input());

    expect(await db.select().from(workspaces).where(eq(workspaces.id, existing.id))).toEqual(before);
  });
});
