import type { ChangePasswordResponse, RevokedCredentials, UserId } from '@physalis/contracts';
import { agentSessions, authSessions, connections, users, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { hashPassword, hashSessionToken, verifyPassword } from '../domain/auth.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { INVALID_CURRENT_PASSWORD, parseChangePasswordInput, SAME_PASSWORD } from '../domain/profile.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const ACCOUNT_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

export interface RevokeOptions {
  readonly keepSessionHash?: string;
  readonly keepTokens: boolean;
}

export async function revokeCredentials(tx: Transaction, userId: UserId, now: Date, options: RevokeOptions): Promise<RevokedCredentials> {
  const sessions = await tx
    .update(authSessions)
    .set({ revokedAt: now })
    .where(
      and(
        eq(authSessions.userId, userId),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now),
        options.keepSessionHash === undefined ? undefined : ne(authSessions.tokenHash, options.keepSessionHash),
      ),
    )
    .returning({ id: authSessions.id });
  if (options.keepTokens) return { sessions: sessions.length, mcpTokens: 0, agentSessions: 0 };
  const tokens = await tx
    .update(connections)
    .set({ revokedAt: now })
    .where(
      and(
        eq(connections.createdByUserId, userId),
        isNull(connections.revokedAt),
        or(isNull(connections.expiresAt), gt(connections.expiresAt, now)),
      ),
    )
    .returning({ id: connections.id });
  const nowIso = now.toISOString();
  const ended = await tx
    .update(agentSessions)
    .set({ endedAt: sql`greatest(${agentSessions.startedAt}, least(${nowIso}::timestamptz, ${agentSessions.expiresAt}))` })
    .where(and(eq(agentSessions.authorizedByUserId, userId), isNull(agentSessions.endedAt)))
    .returning({ id: agentSessions.id });
  return { sessions: sessions.length, mcpTokens: tokens.length, agentSessions: ended.length };
}

export async function changePassword(
  db: Database,
  userId: UserId,
  sessionToken: string,
  input: unknown,
  now: Date,
): Promise<ChangePasswordResponse> {
  return withSpan(SPAN_NAMES.authChangePassword, ACCOUNT_SPAN, async () => {
    const { currentPassword, newPassword } = parseChangePasswordInput(input);
    const storedHash = await readPasswordHash(db, userId);
    if (!(await verifyPassword(currentPassword, storedHash))) throw new DomainFailure(INVALID_CURRENT_PASSWORD);
    if (newPassword.normalize('NFKC') === currentPassword.normalize('NFKC')) throw new DomainFailure(SAME_PASSWORD);
    const passwordHash = await hashPassword(newPassword);
    const revoked = await inTransaction(db, async (tx) => {
      const updated = await tx
        .update(users)
        .set({ passwordHash })
        .where(and(eq(users.id, userId), eq(users.passwordHash, storedHash)))
        .returning({ id: users.id });
      if (updated.length === 0) throw new DomainFailure(INVALID_CURRENT_PASSWORD);
      return revokeCredentials(tx, userId, now, { keepSessionHash: hashSessionToken(sessionToken), keepTokens: false });
    });
    return { revoked };
  });
}

const PasswordRow = z.object({ passwordHash: z.string() });

export async function readPasswordHash(db: Database, userId: UserId): Promise<string> {
  const [row] = await inTransaction(db, (tx) =>
    tx.select({ passwordHash: sql<string>`coalesce(${users.passwordHash}, '')` }).from(users).where(eq(users.id, userId)),
  );
  return PasswordRow.parse(row).passwordHash;
}
