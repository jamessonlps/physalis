import { UserId, type DomainError, type RevokedCredentials } from '@physalis/contracts';
import { actors, agentSessions, authSessions, connections, users, workspaceMembers, type Database } from '@physalis/db';
import { createAgentActor, createWorkspace, grantAgentSession, openTestDb, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

const NOW = new Date();
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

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

const secret = () => `Password-${randomBytes(18).toString('base64url')}`;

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
  const password = secret();
  const email = `person-${crypto.randomUUID()}@example.test`;
  const account = await core.createAccount({ email, displayName: 'Person', workspaceName: 'First', password });
  const other = await createWorkspace(db, { name: 'Second' });
  await db.insert(workspaceMembers).values({ workspaceId: other.id, userId: account.userId, role: 'owner' });
  const [otherActor] = await db.insert(actors).values({ workspaceId: other.id, kind: 'user', userId: account.userId, name: 'Person' }).returning({ id: actors.id });
  const first = { workspaceId: account.workspaceId, actorId: account.actorId };
  const second = { workspaceId: other.id, actorId: otherActor?.id ?? '' };
  const active = await grantAgentSession(db, { ctx: first, agentActorId: (await createAgentActor(db, { workspaceId: first.workspaceId, name: 'Active Agent' })).id, now: NOW });
  const expired = await grantAgentSession(db, {
    ctx: first,
    agentActorId: (await createAgentActor(db, { workspaceId: first.workspaceId, name: 'Expired Agent' })).id,
    now: minutesAgo(60),
  });
  const elsewhere = await grantAgentSession(db, { ctx: second, agentActorId: (await createAgentActor(db, { workspaceId: second.workspaceId, name: 'Agent of the second' })).id, now: NOW });
  const login = async () => {
    const result = await core.login({ email, password }, NOW);
    if (result === null) throw new Error('the login should succeed');
    return result.session.token;
  };
  return { email, password, userId: UserId.parse(account.userId), grants: [active, expired, elsewhere], sessions: [await login(), await login()] };
}

async function credentialState(grants: readonly { token: string; tokenId: string; sessionId: string }[], sessions: readonly string[]) {
  return {
    sessions: await Promise.all(sessions.map(async (token) => (await core.authenticate(token, NOW)) !== null)),
    tokens: await Promise.all(grants.map(async (grant) => (await core.authenticateMcpToken(grant.token, NOW)) !== null)),
    agentSessionsEnded: (
      await db.select({ endedAt: agentSessions.endedAt }).from(agentSessions).where(inArray(agentSessions.id, grants.map((grant) => grant.sessionId))).orderBy(asc(agentSessions.startedAt))
    ).map((row) => row.endedAt),
  };
}

async function hashOf(userId: string) {
  const [row] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId));
  return row?.hash;
}

describe('[core:password-revokes-credentials] changing the password ends the person\'s credentials', () => {
  it('[core:password-revokes-credentials] the request\'s session stays, the others fall, the MCP tokens of both workspaces and the open agent sessions end; the ones of another person stay', async () => {
    const me = await person();
    const someoneElse = await person();
    const newPassword = secret();
    const [keep, drop] = me.sessions;

    const result = await core.changePassword(me.userId, keep ?? '', { currentPassword: me.password, newPassword }, NOW);

    const expected: RevokedCredentials = { sessions: 1, mcpTokens: 3, agentSessions: 3 };
    expect(result).toEqual({ revoked: expected });
    const state = await credentialState(me.grants, [keep ?? '', drop ?? '']);
    expect(state.sessions).toEqual([true, false]);
    expect(state.tokens).toEqual([false, false, false]);
    const [expiredRow] = await db.select({ expiresAt: agentSessions.expiresAt, endedAt: agentSessions.endedAt }).from(agentSessions).where(eq(agentSessions.id, me.grants[1]?.sessionId ?? ''));
    expect(expiredRow?.endedAt).toEqual(expiredRow?.expiresAt);
    expect(state.agentSessionsEnded.filter((endedAt) => endedAt?.getTime() === NOW.getTime())).toHaveLength(2);
    const theirs = await credentialState(someoneElse.grants, someoneElse.sessions);
    expect(theirs).toEqual({ sessions: [true, true], tokens: [true, true, true], agentSessionsEnded: [null, null, null] });
    expect(await core.login({ email: me.email, password: me.password }, NOW)).toBeNull();
    expect(await core.login({ email: me.email, password: newPassword }, NOW)).not.toBeNull();
  });

  it('[core:password-revokes-credentials] the CLI\'s setPassword does the same and also drops all the login sessions', async () => {
    const me = await person();

    const result = await core.setPassword(me.email, secret(), NOW);

    expect(result).toEqual({ sessions: 2, mcpTokens: 3, agentSessions: 3 });
    expect(await credentialState(me.grants, me.sessions)).toMatchObject({ sessions: [false, false], tokens: [false, false, false] });
  });

  it('[core:password-revokes-credentials] of two simultaneous changes, one wins and the other gets invalid_current_password', async () => {
    const me = await person();
    const [first, second] = [secret(), secret()];

    const outcomes = await Promise.allSettled([
      core.changePassword(me.userId, me.sessions[0] ?? '', { currentPassword: me.password, newPassword: first }, NOW),
      core.changePassword(me.userId, me.sessions[1] ?? '', { currentPassword: me.password, newPassword: second }, NOW),
    ]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason instanceof DomainFailure ? rejected.reason.error : null).toEqual({
      kind: 'validation',
      issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }],
    });
    const winner = outcomes[0].status === 'fulfilled' ? first : second;
    expect(await core.login({ email: me.email, password: winner }, NOW)).not.toBeNull();
  });
});

describe('[core:password-keep-tokens] the CLI with --keep-tokens', () => {
  it('[core:password-keep-tokens] with keepTokens, the MCP tokens and the agent sessions continue; only the login sessions fall', async () => {
    const me = await person();

    const result = await core.setPassword(me.email, secret(), NOW, { keepTokens: true });

    expect(result).toEqual({ sessions: 2, mcpTokens: 0, agentSessions: 0 });
    expect(await credentialState(me.grants, me.sessions)).toEqual({ sessions: [false, false], tokens: [true, true, true], agentSessionsEnded: [null, null, null] });
  });
});

describe('[core:wrong-current-password] a wrong current password changes nothing', () => {
  it('[core:wrong-current-password] is validation on currentPassword, and the hash, the sessions and the tokens stay as they were', async () => {
    const me = await person();
    const hashBefore = await hashOf(me.userId);
    const sessionsBefore = await db.select().from(authSessions).where(eq(authSessions.userId, me.userId));
    const tokensBefore = await db.select().from(connections).where(eq(connections.createdByUserId, me.userId));

    const error = await domainErrorOf(core.changePassword(me.userId, me.sessions[0] ?? '', { currentPassword: 'not-the-password', newPassword: secret() }, NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] });
    expect(await hashOf(me.userId)).toBe(hashBefore);
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, me.userId))).toEqual(sessionsBefore);
    expect(await db.select().from(connections).where(eq(connections.createdByUserId, me.userId))).toEqual(tokensBefore);
    expect((await credentialState(me.grants, me.sessions)).agentSessionsEnded).toEqual([null, null, null]);
  });

  it('[core:wrong-current-password] the new one equal to the current is same_password on newPassword, changing nothing', async () => {
    const me = await person();
    const hashBefore = await hashOf(me.userId);

    const error = await domainErrorOf(core.changePassword(me.userId, me.sessions[0] ?? '', { currentPassword: me.password, newPassword: me.password }, NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['newPassword'], code: 'same_password' }] });
    expect(await hashOf(me.userId)).toBe(hashBefore);
    expect((await credentialState(me.grants, me.sessions)).sessions).toEqual([true, true]);
  });

  it('[core:wrong-current-password] a person without a stored password: no current password matches', async () => {
    const me = await person();
    await db.update(users).set({ passwordHash: null }).where(eq(users.id, me.userId));

    const error = await domainErrorOf(core.changePassword(me.userId, me.sessions[0] ?? '', { currentPassword: me.password, newPassword: secret() }, NOW));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] });
  });
});
