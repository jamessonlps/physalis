import {
  ActorId,
  AuthUser,
  UserId,
  type AuthSession,
  type RevokedCredentials,
  EmailAddress,
  LoginInput,
  WorkspaceSummary,
  type WorkspaceId,
} from '@physalis/contracts';
import { actors, authSessions, users, workspaceMembers, workspaces, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isSessionToken,
  parseNewPassword,
  sessionExpiry,
  verifyPassword,
} from '../domain/auth.ts';
import type { LoginResult, SetPasswordOptions } from '../domain/results.ts';
import { revokeCredentials } from './change-password.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const AUTH_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

export async function workspacesOf(tx: Transaction, userId: UserId): Promise<WorkspaceSummary[]> {
  const rows = await tx
    .select({
      id: workspaces.id,
      name: workspaces.name,
      role: workspaceMembers.role,
      actorId: actors.id,
      actorName: actors.name,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .leftJoin(actors, and(eq(actors.workspaceId, workspaceMembers.workspaceId), eq(actors.userId, workspaceMembers.userId)))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaces.name), asc(workspaces.id));
  return z.array(WorkspaceSummary).parse(
    rows.map(({ actorId, actorName, ...workspace }) => ({
      ...workspace,
      actor: actorId === null || actorName === null ? null : { id: actorId, name: actorName },
    })),
  );
}

export async function login(db: Database, input: LoginInput, now: Date): Promise<LoginResult | null> {
  return withSpan(SPAN_NAMES.authLogin, AUTH_SPAN, async () => {
    const { email, password } = parseOrFail(LoginInput, input);
    const [row] = await inTransaction(db, (tx) =>
      tx
        .select({ id: users.id, email: users.email, timezone: users.timezone, locale: users.locale, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.email, email)),
    );
    const valid = await verifyPassword(password, row?.passwordHash ?? null);
    if (row === undefined || !valid) return null;
    const user = AuthUser.parse(row);
    return inTransaction(db, async (tx) => {
      const session = await openLoginSession(tx, user.id, now);
      return { session, me: { user, workspaces: await workspacesOf(tx, user.id) } };
    });
  });
}

export async function authenticate(db: Database, token: string, now: Date): Promise<AuthUser | null> {
  if (!isSessionToken(token)) return null;
  const [row] = await inTransaction(db, (tx) =>
    tx
      .select({ id: users.id, email: users.email, timezone: users.timezone, locale: users.locale })
      .from(authSessions)
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(
        and(
          eq(authSessions.tokenHash, hashSessionToken(token)),
          isNull(authSessions.revokedAt),
          gt(authSessions.expiresAt, now),
        ),
      ),
  );
  return row === undefined ? null : AuthUser.parse(row);
}

export async function logout(db: Database, token: string, now: Date): Promise<void> {
  await withSpan(SPAN_NAMES.authLogout, AUTH_SPAN, async () => {
    if (!isSessionToken(token)) return;
    await inTransaction(db, (tx) =>
      tx
        .update(authSessions)
        .set({ revokedAt: now })
        .where(and(eq(authSessions.tokenHash, hashSessionToken(token)), isNull(authSessions.revokedAt))),
    );
  });
}

export async function setPassword(
  db: Database,
  email: string,
  password: string,
  now: Date,
  options: SetPasswordOptions = {},
): Promise<RevokedCredentials | null> {
  const normalized = parseOrFail(EmailAddress, email, ['email']);
  const passwordHash = await hashPassword(parseNewPassword(password));
  return inTransaction(db, async (tx) => {
    const updated = await tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.email, normalized))
      .returning({ id: users.id });
    const [user] = updated;
    if (user === undefined) return null;
    return revokeCredentials(tx, UserId.parse(user.id), now, { keepTokens: options.keepTokens === true });
  });
}

export async function openLoginSession(tx: Transaction, userId: UserId, now: Date): Promise<AuthSession> {
  const token = generateSessionToken();
  const expiresAt = sessionExpiry(now);
  await tx.insert(authSessions).values({ userId, tokenHash: hashSessionToken(token), createdAt: now, expiresAt });
  return { token, expiresAt };
}

export async function listWorkspaces(db: Database, userId: UserId): Promise<WorkspaceSummary[]> {
  return inTransaction(db, (tx) => workspacesOf(tx, userId));
}

export async function resolveActor(db: Database, userId: UserId, workspaceId: WorkspaceId): Promise<ActorId | null> {
  const [row] = await inTransaction(db, (tx) =>
    tx
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.workspaceId, workspaceId), eq(actors.userId, userId))),
  );
  return row === undefined ? null : ActorId.parse(row.id);
}
