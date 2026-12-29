import { ConnectionAuth, ConnectionScope, OAUTH_ACCESS_TOKEN_SECONDS, type WorkspaceId } from '@physalis/contracts';
import { connections, oauthClients, oauthGrants, oauthTokens, workspaceMembers, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  accessTokenExpiresAt,
  generateOauthAccessToken,
  generateOauthRefreshToken,
  hashOauthSecret,
  isOauthAccessToken,
  isOauthRefreshToken,
  refreshTokenExpiresAt,
  sameMcpResource,
} from '../domain/oauth.ts';
import type { IssuedOauthTokens, OauthTokenOutcome } from '../domain/results.ts';
import { FEATURES, inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const INSTALLATION_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.agents };

const LAST_USED_STEP_MS = 60 * 1000;

export const GrantRow = z.object({
  grantId: z.uuid(),
  workspaceId: z.uuid(),
  connectionId: z.uuid(),
  resource: z.string(),
  clientId: z.string(),
  scopes: z.array(ConnectionScope),
  usable: z.boolean(),
});
export type GrantRow = z.infer<typeof GrantRow>;

export const GRANT_COLUMNS = {
  grantId: oauthGrants.id,
  workspaceId: oauthGrants.workspaceId,
  connectionId: oauthGrants.connectionId,
  resource: oauthGrants.resource,
  clientId: oauthClients.clientId,
  scopes: connections.scopes,
};

export async function revokeGrantTokens(tx: Transaction, workspaceId: string, grantIds: readonly string[], now: Date): Promise<void> {
  if (grantIds.length === 0) return;
  await tx
    .update(oauthTokens)
    .set({ revokedAt: now })
    .where(and(eq(oauthTokens.workspaceId, workspaceId), inArray(oauthTokens.grantId, [...grantIds]), isNull(oauthTokens.revokedAt)));
}

export async function revokeConnectionOauthTokens(tx: Transaction, workspaceId: WorkspaceId, connectionId: string, now: Date): Promise<void> {
  const grants = await tx
    .select({ id: oauthGrants.id })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.workspaceId, workspaceId), eq(oauthGrants.connectionId, connectionId)));
  await revokeGrantTokens(
    tx,
    workspaceId,
    grants.map((grant) => grant.id),
    now,
  );
}

export async function issueTokenPair(tx: Transaction, grant: GrantRow, now: Date): Promise<IssuedOauthTokens> {
  const accessToken = generateOauthAccessToken();
  const refreshToken = generateOauthRefreshToken();
  await tx.insert(oauthTokens).values([
    { workspaceId: grant.workspaceId, grantId: grant.grantId, kind: 'access', tokenHash: hashOauthSecret(accessToken), createdAt: now, expiresAt: accessTokenExpiresAt(now) },
    { workspaceId: grant.workspaceId, grantId: grant.grantId, kind: 'refresh', tokenHash: hashOauthSecret(refreshToken), createdAt: now, expiresAt: refreshTokenExpiresAt(now) },
  ]);
  return { accessToken, refreshToken, expiresIn: OAUTH_ACCESS_TOKEN_SECONDS, scopes: grant.scopes };
}

export function grantSelection(tx: Transaction) {
  return tx
    .select({ ...GRANT_COLUMNS, member: workspaceMembers.userId, connectionRevokedAt: connections.revokedAt })
    .from(oauthGrants)
    .innerJoin(connections, and(eq(connections.workspaceId, oauthGrants.workspaceId), eq(connections.id, oauthGrants.connectionId)))
    .innerJoin(oauthClients, eq(oauthClients.id, connections.oauthClientId))
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)));
}

export function grantOf(row: { readonly member: string | null; readonly connectionRevokedAt: Date | null } & Record<string, unknown>): GrantRow {
  return GrantRow.parse({ ...row, usable: row.connectionRevokedAt === null && row.member !== null });
}

const RefreshRow = z.object({ tokenId: z.uuid(), expiresAt: z.date(), usedAt: z.date().nullable(), tokenRevokedAt: z.date().nullable() });

export async function refreshOauthTokens(
  db: Database,
  input: { readonly clientId: string; readonly refreshToken: string; readonly resource: string | null },
  now: Date,
): Promise<OauthTokenOutcome> {
  return withSpan(SPAN_NAMES.oauthTokenRefresh, INSTALLATION_SPAN, async (span) => {
    if (!isOauthRefreshToken(input.refreshToken)) return { ok: false, error: 'invalid_grant' };
    return inTransaction(db, async (tx): Promise<OauthTokenOutcome> => {
      const [found] = await grantSelection(tx)
        .innerJoin(oauthTokens, and(eq(oauthTokens.workspaceId, oauthGrants.workspaceId), eq(oauthTokens.grantId, oauthGrants.id)))
        .where(and(eq(oauthTokens.tokenHash, hashOauthSecret(input.refreshToken)), eq(oauthTokens.kind, 'refresh')))
        .for('update', { of: oauthTokens });
      if (found === undefined) return { ok: false, error: 'invalid_grant' };
      const grant = grantOf(found);
      span.setAttribute(ATTRIBUTES.workspaceId, grant.workspaceId);
      const [tokenRow] = await tx
        .select({ tokenId: oauthTokens.id, expiresAt: oauthTokens.expiresAt, usedAt: oauthTokens.usedAt, tokenRevokedAt: oauthTokens.revokedAt })
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, hashOauthSecret(input.refreshToken)));
      const token = RefreshRow.parse(tokenRow);
      if (token.tokenRevokedAt !== null) return { ok: false, error: 'invalid_grant' };
      if (token.usedAt !== null) {
        await revokeGrantTokens(tx, grant.workspaceId, [grant.grantId], now);
        return { ok: false, error: 'invalid_grant' };
      }
      if (token.expiresAt <= now || grant.clientId !== input.clientId || !grant.usable) return { ok: false, error: 'invalid_grant' };
      if (input.resource !== null && !sameMcpResource(input.resource, grant.resource)) return { ok: false, error: 'invalid_target' };
      await tx.update(oauthTokens).set({ usedAt: now }).where(and(eq(oauthTokens.workspaceId, grant.workspaceId), eq(oauthTokens.id, token.tokenId)));
      return { ok: true, tokens: await issueTokenPair(tx, grant, now) };
    });
  });
}

export async function revokeOauthToken(db: Database, token: string, now: Date): Promise<void> {
  await withSpan(SPAN_NAMES.oauthTokenRevoke, INSTALLATION_SPAN, async () => {
    if (!isOauthAccessToken(token) && !isOauthRefreshToken(token)) return;
    await inTransaction(db, async (tx) => {
      const [found] = await tx
        .select({ id: oauthTokens.id, workspaceId: oauthTokens.workspaceId, grantId: oauthTokens.grantId, kind: oauthTokens.kind })
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, hashOauthSecret(token)));
      if (found === undefined) return;
      if (found.kind === 'refresh') {
        await revokeGrantTokens(tx, found.workspaceId, [found.grantId], now);
        return;
      }
      await tx
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(and(eq(oauthTokens.workspaceId, found.workspaceId), eq(oauthTokens.id, found.id), isNull(oauthTokens.revokedAt)));
    });
  });
}

export async function authenticateOauthAccessToken(db: Database, token: string, resource: string, now: Date): Promise<ConnectionAuth | null> {
  return withSpan(SPAN_NAMES.oauthTokenAuthenticate, INSTALLATION_SPAN, async (span) => {
    if (!isOauthAccessToken(token)) return null;
    return inTransaction(db, async (tx) => {
      const [row] = await tx
        .select({ workspaceId: connections.workspaceId, connectionId: connections.id, agentActorId: connections.agentActorId, resource: oauthGrants.resource })
        .from(oauthTokens)
        .innerJoin(oauthGrants, and(eq(oauthGrants.workspaceId, oauthTokens.workspaceId), eq(oauthGrants.id, oauthTokens.grantId)))
        .innerJoin(connections, and(eq(connections.workspaceId, oauthGrants.workspaceId), eq(connections.id, oauthGrants.connectionId)))
        .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)))
        .where(
          and(
            eq(oauthTokens.tokenHash, hashOauthSecret(token)),
            eq(oauthTokens.kind, 'access'),
            isNull(oauthTokens.revokedAt),
            gt(oauthTokens.expiresAt, now),
            isNull(connections.revokedAt),
          ),
        );
      if (row === undefined || !sameMcpResource(row.resource, resource)) return null;
      span.setAttribute(ATTRIBUTES.workspaceId, row.workspaceId);
      await tx
        .update(connections)
        .set({ lastUsedAt: now })
        .where(
          and(
            eq(connections.workspaceId, row.workspaceId),
            eq(connections.id, row.connectionId),
            or(isNull(connections.lastUsedAt), lte(connections.lastUsedAt, new Date(now.getTime() - LAST_USED_STEP_MS))),
          ),
        );
      return ConnectionAuth.parse({ workspaceId: row.workspaceId, actorId: row.agentActorId, connectionId: row.connectionId });
    });
  });
}
