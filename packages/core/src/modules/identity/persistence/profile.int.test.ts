import { UserId, type DomainError } from '@physalis/contracts';
import { actors, users, workspaceMembers, type Database } from '@physalis/db';
import { createUserActor, openTestDb, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

const NOW = new Date();

let testDb: TestDb;
let db: Database;
let core: ApiCore;

beforeAll(async () => {
  testDb = await openTestDb();
  db = testDb.db;
  core = createCore(db);
});

afterAll(async () => {
  await testDb.dispose();
});

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function person() {
  const password = `Password-${randomBytes(18).toString('base64url')}`;
  const email = `profile-${crypto.randomUUID()}@example.test`;
  const account = await core.createAccount({ email, displayName: 'Old name', workspaceName: 'First', password });
  const second = await core.createAccount({ email: `neighbor-${crypto.randomUUID()}@example.test`, displayName: 'Neighbor', workspaceName: 'Second', password });
  await db.insert(workspaceMembers).values({ workspaceId: second.workspaceId, userId: account.userId, role: 'owner' });
  await db.insert(actors).values({ workspaceId: second.workspaceId, kind: 'user', userId: account.userId, name: 'Old name' });
  const session = await core.login({ email, password }, NOW);
  return { email, password, userId: UserId.parse(account.userId), neighbor: second, token: session?.session.token ?? '' };
}

async function actorNames(userId: string) {
  return (await db.select({ name: actors.name }).from(actors).where(eq(actors.userId, userId))).map((row) => row.name);
}

describe('[core:profile-update] the person\'s profile', () => {
  it('[core:profile-update] the name changes in all the person\'s workspaces and in none of another\'s; the MeResponse already comes updated', async () => {
    const me = await person();

    const result = await core.updateProfile(me.userId, { name: '  New name ' });

    expect(await actorNames(me.userId)).toEqual(['New name', 'New name']);
    expect(await actorNames(me.neighbor.userId)).toEqual(['Neighbor']);
    expect(result.workspaces.map((workspace) => workspace.actor?.name)).toEqual(['New name', 'New name']);
    expect(result.user).toEqual({ id: me.userId, email: me.email, timezone: 'America/Sao_Paulo', locale: 'en' });
    const stranger = await createUserActor(db, { workspaceId: me.neighbor.workspaceId, name: 'Strange one' });
    expect(await actorNames(stranger.user.id)).toEqual(['Strange one']);
  });

  it('[core:profile-update] the time zone is written and the sessions continue', async () => {
    const me = await person();

    const result = await core.updateProfile(me.userId, { timezone: 'Europe/Lisbon' });

    expect(result.user.timezone).toBe('Europe/Lisbon');
    expect(await core.authenticate(me.token, NOW)).toEqual({ id: me.userId, email: me.email, timezone: 'Europe/Lisbon', locale: 'en' });
  });

  it('[core:profile-update] the new email is normalized, asks for the current password and counts on the next login; the session continues', async () => {
    const me = await person();
    const next = `New-${crypto.randomUUID()}@Example.TEST `;

    const result = await core.updateProfile(me.userId, { email: next, currentPassword: me.password });

    const normalized = next.trim().toLowerCase();
    expect(result.user.email).toBe(normalized);
    expect(await core.authenticate(me.token, NOW)).toMatchObject({ email: normalized });
    expect(await core.login({ email: normalized, password: me.password }, NOW)).not.toBeNull();
    expect(await core.login({ email: me.email, password: me.password }, NOW)).toBeNull();
  });

  it('[core:profile-update] an email of another account is email_taken, with the wrong password it is invalid_current_password, and nothing changes', async () => {
    const me = await person();
    const [before] = await db.select().from(users).where(eq(users.id, me.userId));

    const taken = await domainErrorOf(core.updateProfile(me.userId, { email: me.neighbor.email.toUpperCase(), name: 'Another name', currentPassword: me.password }));
    const wrong = await domainErrorOf(core.updateProfile(me.userId, { email: `free-${crypto.randomUUID()}@example.test`, currentPassword: 'not-the-password' }));
    const missing = await domainErrorOf(core.updateProfile(me.userId, { email: `free-${crypto.randomUUID()}@example.test` }));
    const empty = await domainErrorOf(core.updateProfile(me.userId, {}));

    expect(taken).toEqual({ kind: 'validation', issues: [{ path: ['email'], code: 'email_taken' }] });
    expect(wrong).toEqual({ kind: 'validation', issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] });
    expect(missing).toEqual({ kind: 'validation', issues: [{ path: ['currentPassword'], code: 'current_password_required' }] });
    expect(empty).toEqual({ kind: 'validation', issues: [{ path: [], code: 'empty_patch' }] });
    const [after] = await db.select().from(users).where(eq(users.id, me.userId));
    expect(after).toEqual(before);
    expect(await actorNames(me.userId)).toEqual(['Old name', 'Old name']);
  });

  it('[core:profile-update] the same email does not ask for a password nor counts as a change', async () => {
    const me = await person();

    const result = await core.updateProfile(me.userId, { email: me.email.toUpperCase(), timezone: 'UTC' });

    expect(result.user).toEqual({ id: me.userId, email: me.email, timezone: 'UTC', locale: 'en' });
  });
});

describe('[core:profile-locale] the person\'s language', () => {
  it('[core:profile-locale] changes only the language, without a password and without touching the rest; repeating it changes nothing', async () => {
    const me = await person();
    const [before] = await db.select().from(users).where(eq(users.id, me.userId));

    const first = await core.updateProfile(me.userId, { locale: 'pt-BR' });
    const again = await core.updateProfile(me.userId, { locale: 'pt-BR' });

    expect(first.user).toEqual({ id: me.userId, email: me.email, timezone: 'America/Sao_Paulo', locale: 'pt-BR' });
    expect(again).toEqual(first);
    const [after] = await db.select().from(users).where(eq(users.id, me.userId));
    expect(after).toEqual({ ...before, locale: 'pt-BR' });
    expect(await actorNames(me.userId)).toEqual(['Old name', 'Old name']);
    expect(await core.authenticate(me.token, NOW)).toEqual(first.user);
    expect((await core.login({ email: me.email, password: me.password }, NOW))?.me.user.locale).toBe('pt-BR');
    expect((await core.updateProfile(me.userId, { locale: 'en' })).user.locale).toBe('en');
    const [neighbor] = await db.select({ locale: users.locale }).from(users).where(eq(users.email, me.neighbor.email));
    expect(neighbor?.locale).toBe('en');
  });
});
