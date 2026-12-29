import { generateSessionToken, hashSessionToken, sessionExpiry } from '@physalis/core/testing';
import { actors, authSessions, type Database } from '@physalis/db';
import { and, eq } from 'drizzle-orm';

export async function openPersonSession(
  db: Database,
  input: { readonly workspaceId: string; readonly actorId: string; readonly now?: Date },
): Promise<{ readonly token: string; readonly userId: string }> {
  const [actor] = await db
    .select({ userId: actors.userId })
    .from(actors)
    .where(and(eq(actors.workspaceId, input.workspaceId), eq(actors.id, input.actorId)));
  const userId = actor?.userId;
  if (userId === undefined || userId === null) throw new Error('the actor does not belong to a person');
  const token = generateSessionToken();
  await db.insert(authSessions).values({ userId, tokenHash: hashSessionToken(token), expiresAt: sessionExpiry(input.now ?? new Date()) });
  return { token, userId };
}
