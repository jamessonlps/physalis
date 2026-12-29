import { AuthUser, IdentityLoginInput, UserId, type ParsedIdentityLoginInput } from '@physalis/contracts';
import { userIdentities, users, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan, type SpanAttributesInput } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { IdentityLoginResult } from '../domain/results.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { decideIdentityLogin, type IdentityFacts } from '../domain/identity.ts';
import { openLoginSession, workspacesOf } from './auth.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const IDENTITY_SPAN: SpanAttributesInput = { workspace_id: 'none', session_id: NO_SESSION, feature: 'auth' };

const Exists = z.object({ exists: z.boolean() });

async function readFacts(tx: Transaction, input: ParsedIdentityLoginInput): Promise<IdentityFacts> {
  const { rows } = await tx.execute(sql`select exists (select 1 from ${users}) as "exists"`);
  const owners =
    input.email === null
      ? []
      : await tx
          .select({ userId: users.id, identityId: userIdentities.id })
          .from(users)
          .leftJoin(userIdentities, and(eq(userIdentities.userId, users.id), eq(userIdentities.provider, input.provider)))
          .where(eq(users.email, input.email));
  const [owner] = owners;
  const [linked] = await tx
    .select({ userId: userIdentities.userId })
    .from(userIdentities)
    .where(and(eq(userIdentities.provider, input.provider), eq(userIdentities.subject, input.subject)));
  return {
    linkedUserId: linked === undefined ? null : UserId.parse(linked.userId),
    anyUser: Exists.parse(rows[0]).exists,
    emailVerified: input.emailVerified,
    emailOwner: owner === undefined ? null : { userId: UserId.parse(owner.userId), linked: owner.identityId !== null },
  };
}

async function enter(tx: Transaction, userId: UserId, now: Date): Promise<IdentityLoginResult> {
  const [row] = await tx.select({ id: users.id, email: users.email, timezone: users.timezone, locale: users.locale }).from(users).where(eq(users.id, userId));
  const user = AuthUser.parse(row);
  const session = await openLoginSession(tx, user.id, now);
  return { kind: 'ok', session, me: { user, workspaces: await workspacesOf(tx, user.id) } };
}

async function resolve(tx: Transaction, input: ParsedIdentityLoginInput, now: Date): Promise<IdentityLoginResult> {
  const decision = decideIdentityLogin(await readFacts(tx, input));
  if (decision.kind === 'refused') return decision;
  if (decision.kind === 'enter') {
    await tx
      .update(userIdentities)
      .set({ lastUsedAt: now, email: input.email })
      .where(and(eq(userIdentities.provider, input.provider), eq(userIdentities.subject, input.subject)));
    return enter(tx, decision.userId, now);
  }
  const inserted = await tx
    .insert(userIdentities)
    .values({ userId: decision.userId, provider: input.provider, subject: input.subject, email: input.email, createdAt: now, lastUsedAt: now })
    .onConflictDoNothing()
    .returning({ id: userIdentities.id });
  if (inserted.length === 0) return resolve(tx, input, now);
  return enter(tx, decision.userId, now);
}

export async function loginWithIdentity(db: Database, input: IdentityLoginInput, now: Date): Promise<IdentityLoginResult> {
  return withSpan(SPAN_NAMES.authLoginIdentity, IDENTITY_SPAN, async () => {
    const parsed = parseOrFail(IdentityLoginInput, input);
    return inTransaction(db, (tx) => resolve(tx, parsed, now));
  });
}
