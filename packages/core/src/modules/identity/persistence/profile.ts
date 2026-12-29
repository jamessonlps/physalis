import { AuthUser, type MeResponse, type UserId } from '@physalis/contracts';
import { actors, users, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { EMAIL_TAKEN } from '../domain/account.ts';
import { verifyPassword } from '../domain/auth.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { INVALID_CURRENT_PASSWORD, parseUpdateProfileInput } from '../domain/profile.ts';
import { workspacesOf } from './auth.ts';
import { refreshAuthorReminderTimes } from '../../reminders/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const ACCOUNT_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

const AccountRow = z.object({ email: z.string(), passwordHash: z.string() });

export async function updateProfile(db: Database, userId: UserId, input: unknown): Promise<MeResponse> {
  return withSpan(SPAN_NAMES.authUpdateProfile, ACCOUNT_SPAN, async () => {
    const [row] = await inTransaction(db, (tx) =>
      tx
        .select({ email: users.email, passwordHash: sql<string>`coalesce(${users.passwordHash}, '')` })
        .from(users)
        .where(eq(users.id, userId)),
    );
    const account = AccountRow.parse(row);
    const patch = parseUpdateProfileInput(input, account.email);
    if (patch.currentPassword !== undefined && !(await verifyPassword(patch.currentPassword, account.passwordHash))) {
      throw new DomainFailure(INVALID_CURRENT_PASSWORD);
    }
    return inTransaction(db, async (tx) => {
      if (patch.email !== undefined) {
        const moved = await tx
          .update(users)
          .set({ email: patch.email })
          .where(and(eq(users.id, userId), sql`not exists (select 1 from users other where other.email = ${patch.email} and other.id <> ${userId})`))
          .returning({ id: users.id });
        if (moved.length === 0) throw new DomainFailure(EMAIL_TAKEN);
      }
      if (patch.timezone !== undefined) {
        await tx.update(users).set({ timezone: patch.timezone }).where(eq(users.id, userId));
        await refreshAuthorReminderTimes(tx, userId);
      }
      if (patch.locale !== undefined) {
        await tx.update(users).set({ locale: patch.locale }).where(eq(users.id, userId));
      }
      if (patch.name !== undefined) {
        await tx
          .update(actors)
          .set({ name: patch.name })
          .where(and(eq(actors.userId, userId), eq(actors.kind, 'user')));
      }
      const [user] = await tx
        .select({ id: users.id, email: users.email, timezone: users.timezone, locale: users.locale })
        .from(users).where(eq(users.id, userId));
      return { user: AuthUser.parse(user), workspaces: await workspacesOf(tx, userId) };
    });
  });
}
