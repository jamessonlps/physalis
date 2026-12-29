import { UserId, WorkspaceId } from '@physalis/contracts';
import { actors, authSessions, users, workspaceMembers, type Database } from '@physalis/db';
import { createUser, createUserActor, createWorkspace, openTestDb, TEST_USER_PASSWORD, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_TTL_MS, hashPassword } from '../domain/auth.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { authenticate, listWorkspaces, login, logout, resolveActor, setPassword } from './auth.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

const DEV_EMAIL = 'dev@physalis.local';
const NOW = new Date('2026-11-06T12:00:00.000Z');

let testDb: TestDb;
let db: Database;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  db = testDb.db;
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  exporter.reset();
  await db.delete(authSessions);
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(TEST_USER_PASSWORD) })
    .where(eq(users.email, DEV_EMAIL));
});

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

async function devLogin(now = NOW): Promise<string> {
  const result = await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, now);
  if (result === null) throw new Error('the dev user login should succeed');
  return result.session.token;
}

async function devUserId(): Promise<UserId> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, DEV_EMAIL));
  if (row === undefined) throw new Error('dev user missing');
  return UserId.parse(row.id);
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

describe('[core:login] login and session', () => {
  it('[core:login] with the right password it opens the session: 43-character token, only the sha256 in the database, 30-day validity', async () => {
    const result = await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW);

    expect(result?.session.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result?.session.expiresAt.getTime()).toBe(NOW.getTime() + SESSION_TTL_MS);
    const stored = await db.select().from(authSessions);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ tokenHash: sha256(result?.session.token ?? ''), revokedAt: null });
    expect(stored[0]?.createdAt).toEqual(NOW);
    expect(stored[0]?.expiresAt).toEqual(result?.session.expiresAt);
    expect(JSON.stringify(stored)).not.toContain(result?.session.token ?? 'no-token');
  });

  it('[core:login] returns the user (without the password hash) and their workspaces, in name order', async () => {
    const result = await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW);

    expect(result?.me.user).toEqual({ id: await devUserId(), email: DEV_EMAIL, timezone: 'America/Sao_Paulo', locale: 'en' });
    expect(result?.me.workspaces.map((workspace) => [workspace.name, workspace.role])).toEqual([
      ['Aurora Studio', 'owner'],
      ['Breeze Cooperative', 'owner'],
    ]);
    expect(JSON.stringify(result)).not.toContain('scrypt');
  });

  it('[core:login] the email counts regardless of case and of edge spaces', async () => {
    const result = await login(db, { email: '  Dev@Physalis.LOCAL ', password: TEST_USER_PASSWORD }, NOW);

    expect(result?.me.user.email).toBe(DEV_EMAIL);
  });

  it('[core:login] a wrong password and an unknown email give the same result (null) and do not create a session', async () => {
    const wrongPassword = await login(db, { email: DEV_EMAIL, password: 'wrong-password' }, NOW);
    const unknownEmail = await login(db, { email: 'nobody@physalis.local', password: TEST_USER_PASSWORD }, NOW);

    expect(wrongPassword).toBeNull();
    expect(unknownEmail).toBeNull();
    expect(await db.select().from(authSessions)).toEqual([]);
  });

  it('[core:login] a user without a password set cannot sign in', async () => {
    const user = await createUser(db, { email: 'without-password@physalis.local' });

    const result = await login(db, { email: user.email, password: 'any-long-password' }, NOW);

    expect(result).toBeNull();
  });

  it('[core:login] an email outside the format is a validation error, without echoing the value', async () => {
    const error = await domainErrorOf(login(db, { email: 'not-an-email', password: 'x' }, NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['email'], code: 'invalid_format' }] });
  });

  it('[core:login] each login opens its own session, with a different token', async () => {
    const first = await devLogin();
    const second = await devLogin();

    expect(first).not.toBe(second);
    expect(await db.select().from(authSessions)).toHaveLength(2);
  });
});

describe('[core:session] authentication, expiry and logout', () => {
  it('[core:session] the token of the open session returns the user', async () => {
    const token = await devLogin();

    const user = await authenticate(db, token, new Date(NOW.getTime() + 60_000));

    expect(user).toEqual({ id: await devUserId(), email: DEV_EMAIL, timezone: 'America/Sao_Paulo', locale: 'en' });
  });

  it('[core:session] an unknown token or one outside the format does not authenticate', async () => {
    await devLogin();

    expect(await authenticate(db, 'A'.repeat(43), NOW)).toBeNull();
    expect(await authenticate(db, 'brief', NOW)).toBeNull();
    expect(await authenticate(db, '', NOW)).toBeNull();
  });

  it('[core:session] it is valid up to the instant of expiry and not after (30 days)', async () => {
    const token = await devLogin();

    expect(await authenticate(db, token, new Date(NOW.getTime() + SESSION_TTL_MS - 1))).not.toBeNull();
    expect(await authenticate(db, token, new Date(NOW.getTime() + SESSION_TTL_MS))).toBeNull();
    expect(await authenticate(db, token, new Date(NOW.getTime() + SESSION_TTL_MS + 1))).toBeNull();
  });

  it('[core:session] logout revokes the session: the same token stops authenticating, and repeating does nothing', async () => {
    const token = await devLogin();
    const other = await devLogin();

    await logout(db, token, new Date(NOW.getTime() + 1000));
    await logout(db, token, new Date(NOW.getTime() + 5000));

    expect(await authenticate(db, token, NOW)).toBeNull();
    expect(await authenticate(db, other, NOW)).not.toBeNull();
    const [revoked] = await db.select().from(authSessions).where(eq(authSessions.tokenHash, sha256(token)));
    expect(revoked?.revokedAt).toEqual(new Date(NOW.getTime() + 1000));
  });

  it('[core:session] logout with an unknown or malformed token does not touch any session', async () => {
    const token = await devLogin();

    await logout(db, 'A'.repeat(43), NOW);
    await logout(db, 'garbage', NOW);

    expect(await authenticate(db, token, NOW)).not.toBeNull();
  });
});

describe('[core:password] password change', () => {
  it('[core:password] the new password works, the old one does not, and the open sessions are revoked', async () => {
    const token = await devLogin();

    const changed = await setPassword(db, ' DEV@physalis.local', 'the-very-long-new-password', NOW);

    expect(changed).toEqual({ sessions: 1, mcpTokens: 0, agentSessions: 0 });
    expect(await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW)).toBeNull();
    expect(await login(db, { email: DEV_EMAIL, password: 'the-very-long-new-password' }, NOW)).not.toBeNull();
    expect(await authenticate(db, token, NOW)).toBeNull();
  });

  it('[core:password] an unknown email returns null and changes nothing', async () => {
    const token = await devLogin();

    expect(await setPassword(db, 'nobody@physalis.local', 'the-very-long-new-password', NOW)).toBeNull();

    expect(await authenticate(db, token, NOW)).not.toBeNull();
  });

  it('[core:password] a short password is a validation error and the old password keeps working', async () => {
    const error = await domainErrorOf(setPassword(db, DEV_EMAIL, 'short', NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['password'], code: 'too_small' }] });
    expect(await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW)).not.toBeNull();
  });

  it('[core:password] an email outside the format is a validation error on email', async () => {
    const error = await domainErrorOf(setPassword(db, 'no-at-sign', 'the-very-long-new-password', NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['email'], code: 'invalid_format' }] });
  });
});

describe('[core:members] workspaces and the user actor', () => {
  it('[core:members] lists only the workspaces the user is a member of', async () => {
    const stranger = await createWorkspace(db, { name: 'Zeta from other owner' });

    const list = await listWorkspaces(db, await devUserId());

    expect(list.map((workspace) => workspace.name)).toEqual(['Aurora Studio', 'Breeze Cooperative']);
    expect(list.map((workspace) => workspace.id)).not.toContain(stranger.id);
  });

  it('[core:members] resolves the user actor in each workspace the user is a member of', async () => {
    const userId = await devUserId();
    const own = await db.select({ id: actors.id, workspaceId: actors.workspaceId }).from(actors).where(eq(actors.userId, userId));

    expect(own).toHaveLength(2);
    for (const actor of own) {
      expect(await resolveActor(db, userId, WorkspaceId.parse(actor.workspaceId))).toBe(actor.id);
    }
  });

  it('[core:members] a workspace the user is not a member of, or that does not exist, has no actor', async () => {
    const stranger = await createWorkspace(db);
    const userId = await devUserId();

    expect(await resolveActor(db, userId, WorkspaceId.parse(stranger.id))).toBeNull();
    expect(await resolveActor(db, userId, WorkspaceId.parse(randomUUID()))).toBeNull();
  });
});

describe('[core:me-with-actor] the person\'s actor in each workspace of the login and of the workspace list', () => {
  it('[core:me-with-actor] each workspace carries the person\'s user actor in it, with the same id resolveActor returns and the name the database stores', async () => {
    const userId = await devUserId();

    const list = await listWorkspaces(db, userId);

    expect(list).toHaveLength(2);
    for (const workspace of list) {
      const [stored] = await db
        .select({ id: actors.id, name: actors.name })
        .from(actors)
        .where(and(eq(actors.workspaceId, workspace.id), eq(actors.userId, userId)));
      expect(workspace.actor).toEqual(stored);
      expect(workspace.actor?.id).toBe(await resolveActor(db, userId, WorkspaceId.parse(workspace.id)));
    }
  });

  it('[core:me-with-actor] the login returns the same actor per workspace as the list', async () => {
    const result = await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW);

    expect(result?.me.workspaces).toEqual(await listWorkspaces(db, await devUserId()));
    expect(result?.me.workspaces.map((workspace) => workspace.actor?.name)).toEqual(
      expect.arrayContaining([expect.any(String), expect.any(String)]),
    );
  });

  it('[core:me-with-actor] each person gets their own actor, and not the one of another person in the same workspace', async () => {
    const workspace = await createWorkspace(db, { name: 'Workspace with two people' });
    const first = await createUserActor(db, { workspaceId: workspace.id, name: 'First' });
    const second = await createUserActor(db, { workspaceId: workspace.id, name: 'Second' });

    const [ofFirst] = await listWorkspaces(db, UserId.parse(first.user.id));
    const [ofSecond] = await listWorkspaces(db, UserId.parse(second.user.id));

    expect(ofFirst?.actor).toEqual({ id: first.actor.id, name: 'First' });
    expect(ofSecond?.actor).toEqual({ id: second.actor.id, name: 'Second' });
  });

  it('[core:me-with-actor] a member without a user actor in the workspace comes out with actor null, and the workspace row stays in the list', async () => {
    const workspace = await createWorkspace(db, { name: 'Workspace without actor of the person' });
    const user = await createUser(db);
    await db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id });

    const list = await listWorkspaces(db, UserId.parse(user.id));

    expect(list).toEqual([{ id: workspace.id, name: 'Workspace without actor of the person', role: 'owner', actor: null }]);
  });
});

describe('[core:auth-spans] spans of the login and of the logout', () => {
  it('[core:auth-spans] emit auth.login and auth.logout with the convention, without email, password nor token', async () => {
    const result = await login(db, { email: DEV_EMAIL, password: TEST_USER_PASSWORD }, NOW);
    await login(db, { email: DEV_EMAIL, password: 'wrong-password-leaking' }, NOW);
    await logout(db, result?.session.token ?? '', NOW);

    const spans = exporter.getFinishedSpans().filter((span) => span.name.startsWith('auth.'));
    expect(spans.map((span) => span.name)).toEqual(['auth.login', 'auth.login', 'auth.logout']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: 'none', session_id: 'none', feature: 'auth' });
      const exported = JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status });
      for (const secret of [DEV_EMAIL, TEST_USER_PASSWORD, 'wrong-password-leaking', result?.session.token ?? 'no-token']) {
        expect(exported).not.toContain(secret);
      }
    }
  });
});
