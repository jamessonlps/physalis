import {
  createAgentActor,
  createUser,
  createUserActor,
  createWorkspace,
  expectPostgresRefusal,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actors, authSessions, workspaceMembers } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('users', () => {
  it('stores the user without a password and with the default time zone America/Sao_Paulo', async () => {
    const user = await createUser(testDb.db);
    expect(user.passwordHash).toBeNull();
    expect(user.timezone).toBe('America/Sao_Paulo');
  });

  it('stores the given time zone', async () => {
    const user = await createUser(testDb.db, { timezone: 'Europe/Lisbon' });
    expect(user.timezone).toBe('Europe/Lisbon');
  });

  it('refuses an email with uppercase letters, so that uniqueness does not depend on case', async () => {
    await expectPostgresRefusal(createUser(testDb.db, { email: 'Person@Example.test' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'users_email_check',
    });
  });

  it('refuses an email without an @ or with a space', async () => {
    for (const email of ['no-at-sign.test', 'with space@example.test']) {
      await expectPostgresRefusal(createUser(testDb.db, { email }), {
        code: PG_ERROR.checkViolation,
        constraint: 'users_email_check',
      });
    }
  });

  it('refuses two users with the same email', async () => {
    await createUser(testDb.db, { email: 'repeated@example.test' });
    await expectPostgresRefusal(createUser(testDb.db, { email: 'repeated@example.test' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'users_email_unique',
    });
  });

  it('refuses an empty time zone', async () => {
    await expectPostgresRefusal(createUser(testDb.db, { timezone: '' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'users_timezone_check',
    });
  });
});

describe('auth_sessions', () => {
  it('stores the token hash with its expiry and without revocation', async () => {
    const user = await createUser(testDb.db);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const [session] = await testDb.db
      .insert(authSessions)
      .values({ userId: user.id, tokenHash: 'hash-1', expiresAt })
      .returning();
    expect(session).toMatchObject({ userId: user.id, tokenHash: 'hash-1', revokedAt: null });
    expect(session?.expiresAt.getTime()).toBe(expiresAt.getTime());
  });

  it('refuses two tokens with the same hash', async () => {
    const user = await createUser(testDb.db);
    const expiresAt = new Date(Date.now() + 3_600_000);
    await testDb.db.insert(authSessions).values({ userId: user.id, tokenHash: 'hash-same', expiresAt });
    await expectPostgresRefusal(
      testDb.db.insert(authSessions).values({ userId: user.id, tokenHash: 'hash-same', expiresAt }),
      { code: PG_ERROR.uniqueViolation, constraint: 'auth_sessions_token_hash_unique' },
    );
  });

  it('refuses a session that is born expired', async () => {
    const user = await createUser(testDb.db);
    await expectPostgresRefusal(
      testDb.db.insert(authSessions).values({ userId: user.id, tokenHash: 'hash-expired', expiresAt: new Date(Date.now() - 1000) }),
      { code: PG_ERROR.checkViolation, constraint: 'auth_sessions_expiry_check' },
    );
  });

  it('refuses a session for a non-existent user', async () => {
    await expectPostgresRefusal(
      testDb.db.insert(authSessions).values({
        userId: '019a0000-0000-7000-8000-00000000dead',
        tokenHash: 'hash-ghost',
        expiresAt: new Date(Date.now() + 1000),
      }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'auth_sessions_user_fk' },
    );
  });
});

describe('workspaces, members and actors', () => {
  it('the member role starts as owner and accepts no other value', async () => {
    const workspace = await createWorkspace(testDb.db);
    const user = await createUser(testDb.db);
    await testDb.db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id });
    const [member] = await testDb.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, user.id));
    expect(member?.role).toBe('owner');

    const other = await createUser(testDb.db);
    await expectPostgresRefusal(
      testDb.db.execute(
        sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${workspace.id}, ${other.id}, 'admin')`,
      ),
      { code: '22P02' },
    );
  });

  it('the same user cannot join the same workspace twice', async () => {
    const workspace = await createWorkspace(testDb.db);
    const user = await createUser(testDb.db);
    await testDb.db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id });
    await expectPostgresRefusal(testDb.db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'workspace_members_pkey',
    });
  });

  it('the same user can be a member of two workspaces', async () => {
    const first = await createWorkspace(testDb.db);
    const second = await createWorkspace(testDb.db);
    const user = await createUser(testDb.db);
    await testDb.db.insert(workspaceMembers).values([
      { workspaceId: first.id, userId: user.id },
      { workspaceId: second.id, userId: user.id },
    ]);
    const memberships = await testDb.db.select().from(workspaceMembers).where(eq(workspaceMembers.userId, user.id));
    expect(memberships).toHaveLength(2);
  });

  it('the user actor points to a member, and the agent actor never has a user', async () => {
    const workspace = await createWorkspace(testDb.db);
    const { actor, user } = await createUserActor(testDb.db, { workspaceId: workspace.id });
    const agent = await createAgentActor(testDb.db, { workspaceId: workspace.id });
    expect(actor).toMatchObject({ kind: 'user', userId: user.id });
    expect(agent).toMatchObject({ kind: 'agent', userId: null });
  });

  it('refuses a user-type actor without a user', async () => {
    const workspace = await createWorkspace(testDb.db);
    await expectPostgresRefusal(
      testDb.db.insert(actors).values({ workspaceId: workspace.id, kind: 'user', name: 'No user' }),
      { code: PG_ERROR.checkViolation, constraint: 'actors_kind_user_check' },
    );
  });

  it('refuses an agent-type actor with a user', async () => {
    const workspace = await createWorkspace(testDb.db);
    const user = await createUser(testDb.db);
    await testDb.db.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id });
    await expectPostgresRefusal(
      testDb.db.insert(actors).values({ workspaceId: workspace.id, kind: 'agent', userId: user.id, name: 'Agent with owner' }),
      { code: PG_ERROR.checkViolation, constraint: 'actors_kind_user_check' },
    );
  });

  it('[db:cross-workspace] refuses a user actor from someone who is not a member of the workspace', async () => {
    const workspace = await createWorkspace(testDb.db);
    const stranger = await createUser(testDb.db);
    await expectPostgresRefusal(
      testDb.db.insert(actors).values({ workspaceId: workspace.id, kind: 'user', userId: stranger.id, name: 'Stranger' }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'actors_member_fk' },
    );
  });

  it('a user has at most one actor per workspace, but several agents are allowed', async () => {
    const workspace = await createWorkspace(testDb.db);
    const { user } = await createUserActor(testDb.db, { workspaceId: workspace.id });
    await expectPostgresRefusal(
      testDb.db.insert(actors).values({ workspaceId: workspace.id, kind: 'user', userId: user.id, name: 'Duplicate' }),
      { code: PG_ERROR.uniqueViolation, constraint: 'actors_workspace_user_unique' },
    );
    await createAgentActor(testDb.db, { workspaceId: workspace.id, name: 'Agent 1' });
    await createAgentActor(testDb.db, { workspaceId: workspace.id, name: 'Agent 2' });
    const agents = await testDb.db.select().from(actors).where(eq(actors.workspaceId, workspace.id));
    expect(agents.filter((actor) => actor.kind === 'agent')).toHaveLength(2);
  });

  it('requires the actor\'s and the workspace\'s names with no spaces at the ends', async () => {
    await expectPostgresRefusal(createWorkspace(testDb.db, { name: ' Home' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'workspaces_name_check',
    });
    const workspace = await createWorkspace(testDb.db);
    await expectPostgresRefusal(createAgentActor(testDb.db, { workspaceId: workspace.id, name: 'Agent ' }), {
      code: PG_ERROR.checkViolation,
      constraint: 'actors_name_check',
    });
  });

  it('the actor only exists in a workspace that exists', async () => {
    await expectPostgresRefusal(
      testDb.db
        .insert(actors)
        .values({ workspaceId: '019a0000-0000-7000-8000-00000000dead', kind: 'agent', name: 'Agent ghost' }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'actors_workspace_fk' },
    );
  });
});
