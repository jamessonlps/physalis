import { AuthUser, type FirstAccessInput } from '@physalis/contracts';
import { users, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { hashPassword } from '../domain/auth.ts';
import type { LoginResult } from '../domain/results.ts';
import { parseFirstAccessInput } from '../domain/profile.ts';
import { openLoginSession, workspacesOf } from './auth.ts';
import { insertAccount } from './create-account.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const ACCOUNT_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

export const FIRST_ACCESS_LOCK_KEY = 'auth:first-access';

const Exists = z.object({ exists: z.boolean() });

async function anyUser(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute(sql`select exists (select 1 from ${users}) as "exists"`);
  return Exists.parse(rows[0]).exists;
}

export async function lockFirstAccess(tx: Transaction): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${FIRST_ACCESS_LOCK_KEY}::text, 0))`);
}

export async function firstAccessOpen(db: Database): Promise<boolean> {
  return !(await inTransaction(db, anyUser));
}

export async function firstAccess(db: Database, input: FirstAccessInput, now: Date): Promise<LoginResult | null> {
  return withSpan(SPAN_NAMES.authFirstAccess, ACCOUNT_SPAN, async () => {
    const parsed = parseFirstAccessInput(input);
    if (!(await firstAccessOpen(db))) return null;
    const passwordHash = await hashPassword(parsed.password);
    return inTransaction(db, async (tx) => {
      await lockFirstAccess(tx);
      if (await anyUser(tx)) return null;
      const account = await insertAccount(tx, { email: parsed.email, displayName: parsed.name, workspaceName: parsed.workspaceName }, passwordHash, { timezone: parsed.timezone, locale: parsed.locale });
      const session = await openLoginSession(tx, account.userId, now);
      const user = AuthUser.parse({ id: account.userId, email: account.email, timezone: parsed.timezone, locale: parsed.locale });
      return { session, me: { user, workspaces: await workspacesOf(tx, account.userId) } };
    });
  });
}
