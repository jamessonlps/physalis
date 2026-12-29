import {
  ConnectionId,
  notFound,
  OauthRequestView,
  StoredApproveOauthRequestResponse,
  StoredDenyOauthRequestResponse,
  validation,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { actors, connections, oauthAuthorizationRequests, oauthClients, oauthGrants, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeApproveOauthRequestInput } from '../domain/agents.ts';
import {
  APPROVE_OAUTH_REQUEST_OPERATION,
  authorizationResponseUrl,
  canonicalMcpResource,
  codeExpiresAt,
  DENY_OAUTH_REQUEST_OPERATION,
  generateAuthorizationCode,
  hashOauthSecret,
  isLocalRedirectUri,
  pkceMatches,
  redirectHostOf,
  requestExpiresAt,
  sameMcpResource,
} from '../domain/oauth.ts';
import type { ApproveOauthRequestResult, DenyOauthRequestResult, NewOauthRequest, OauthTokenOutcome } from '../domain/results.ts';
import { DomainFailure, parseContext, parseOrFail } from '../../../shared/domain/index.ts';
import { assertUserActor, FEATURES, inTransaction, spanAttributes, writeAdmin, type Transaction } from '../../../shared/persistence/index.ts';
import { canonicalPlaces, findConnection, writePlaces } from './connections.ts';
import { grantOf, grantSelection, issueTokenPair, revokeGrantTokens } from './oauth-tokens.ts';

const INSTALLATION_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.agents };

const RequestRow = z.object({
  id: z.uuid(),
  clientRef: z.uuid(),
  clientName: z.string(),
  redirectUri: z.string(),
  codeChallenge: z.string(),
  state: z.string(),
  resource: z.string(),
  issuer: z.string(),
  requestedScopes: z.array(z.string()),
  expiresAt: z.date(),
  bindingHash: z.string(),
});
type RequestRow = z.infer<typeof RequestRow>;

const REQUEST_COLUMNS = {
  id: oauthAuthorizationRequests.id,
  clientRef: oauthAuthorizationRequests.clientRef,
  clientName: oauthClients.clientName,
  redirectUri: oauthAuthorizationRequests.redirectUri,
  codeChallenge: oauthAuthorizationRequests.codeChallenge,
  state: oauthAuthorizationRequests.state,
  resource: oauthAuthorizationRequests.resource,
  issuer: oauthAuthorizationRequests.issuer,
  requestedScopes: oauthAuthorizationRequests.requestedScopes,
  expiresAt: oauthAuthorizationRequests.expiresAt,
  bindingHash: oauthAuthorizationRequests.bindingHash,
};

export async function createOauthRequest(db: Database, input: NewOauthRequest, now: Date): Promise<string> {
  return withSpan(SPAN_NAMES.oauthRequestCreate, INSTALLATION_SPAN, () =>
    inTransaction(db, async (tx) => {
      const resource = canonicalMcpResource(input.resource);
      if (resource === null) throw new DomainFailure(validation([{ path: ['resource'], code: 'invalid_target' }]));
      await tx.delete(oauthAuthorizationRequests).where(lte(oauthAuthorizationRequests.expiresAt, now));
      const [row] = await tx
        .insert(oauthAuthorizationRequests)
        .values({
          clientRef: input.clientRef,
          redirectUri: input.redirectUri,
          codeChallenge: input.codeChallenge,
          state: input.state,
          resource,
          issuer: input.issuer,
          requestedScopes: [...input.requestedScopes],
          bindingHash: hashOauthSecret(input.browserBinding),
          createdAt: now,
          expiresAt: requestExpiresAt(now),
        })
        .returning({ id: oauthAuthorizationRequests.id });
      return z.object({ id: z.uuid() }).parse(row).id;
    }),
  );
}

async function pendingRequest(tx: Transaction, requestId: string, browserBinding: string, now: Date, lock: boolean): Promise<RequestRow> {
  const id = z.uuid().safeParse(requestId);
  if (!id.success) throw new DomainFailure(notFound('oauth_request'));
  const query = tx
    .select(REQUEST_COLUMNS)
    .from(oauthAuthorizationRequests)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthAuthorizationRequests.clientRef))
    .where(and(eq(oauthAuthorizationRequests.id, id.data), gt(oauthAuthorizationRequests.expiresAt, now)));
  const rows = await (lock ? query.for('update', { of: oauthAuthorizationRequests }) : query);
  const request = RequestRow.array().max(1).parse(rows)[0];
  if (request?.bindingHash !== hashOauthSecret(browserBinding)) throw new DomainFailure(notFound('oauth_request'));
  return request;
}

export async function getOauthRequest(db: Database, context: ExecutionContextInput, requestId: string, browserBinding: string, now: Date): Promise<OauthRequestView> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.oauthRequestRead, spanAttributes(ctx, FEATURES.agents), () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const request = await pendingRequest(tx, requestId, browserBinding, now, false);
      return OauthRequestView.parse({
        id: request.id,
        client: { name: request.clientName, redirectHost: redirectHostOf(request.redirectUri), local: isLocalRedirectUri(request.redirectUri) },
        requestedScopes: request.requestedScopes,
        expiresAt: request.expiresAt.toISOString(),
      });
    }),
  );
}

const CreatedRow = z.object({ id: z.uuid() });

export async function approveOauthRequest(
  db: Database,
  context: ExecutionContextInput,
  requestId: string,
  browserBinding: string,
  input: unknown,
  idempotencyKey: string,
  now: Date,
): Promise<ApproveOauthRequestResult> {
  const outcome = await writeAdmin(db, context, { requestId, input }, idempotencyKey, {
    span: SPAN_NAMES.oauthRequestApprove,
    operation: APPROVE_OAUTH_REQUEST_OPERATION,
    storedSchema: StoredApproveOauthRequestResponse,
    normalize: (value) => {
      const request = z.object({ requestId: z.string(), input: z.unknown() }).parse(value);
      return { requestId: request.requestId, ...normalizeApproveOauthRequestInput(request.input) };
    },
    hash: (request) => ({ requestId: request.requestId, name: request.name, scopes: [...request.scopes], places: [...request.places] }),
    run: async (tx, ctx, userId, request) => {
      const pending = await pendingRequest(tx, request.requestId, browserBinding, now, true);
      const places = await canonicalPlaces(tx, ctx.workspaceId, request.places, []);
      const [actor] = await tx.insert(actors).values({ workspaceId: ctx.workspaceId, kind: 'agent', name: request.name }).returning({ id: actors.id });
      const [row] = await tx
        .insert(connections)
        .values({
          workspaceId: ctx.workspaceId,
          agentActorId: CreatedRow.parse(actor).id,
          name: request.name,
          kind: 'oauth',
          oauthClientId: pending.clientRef,
          scopes: [...request.scopes],
          createdByUserId: userId,
          createdAt: now,
        })
        .returning({ id: connections.id });
      const connectionId = CreatedRow.parse(row).id;
      await writePlaces(tx, ctx.workspaceId, connectionId, places);
      const code = generateAuthorizationCode();
      await tx.insert(oauthGrants).values({
        workspaceId: ctx.workspaceId,
        connectionId,
        codeHash: hashOauthSecret(code),
        codeChallenge: pending.codeChallenge,
        redirectUri: pending.redirectUri,
        resource: pending.resource,
        createdAt: now,
        codeExpiresAt: codeExpiresAt(now),
      });
      await tx
        .update(oauthClients)
        .set({ authorizedAt: sql`coalesce(${oauthClients.authorizedAt}, ${now.toISOString()}::timestamptz)` })
        .where(eq(oauthClients.id, pending.clientRef));
      await tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, pending.id));
      const connection = await findConnection(tx, ctx.workspaceId, ConnectionId.parse(connectionId), now);
      const redirectTo = authorizationResponseUrl(pending.redirectUri, { code, state: pending.state, iss: pending.issuer });
      return { stored: { connection }, fresh: { redirectTo, connection }, before: null, after: connection };
    },
  });
  if (outcome.replayed) return { response: outcome.stored, replayed: true };
  return { response: outcome.fresh, replayed: false };
}

export async function denyOauthRequest(
  db: Database,
  context: ExecutionContextInput,
  requestId: string,
  browserBinding: string,
  idempotencyKey: string,
  now: Date,
): Promise<DenyOauthRequestResult> {
  const outcome = await writeAdmin(db, context, requestId, idempotencyKey, {
    span: SPAN_NAMES.oauthRequestDeny,
    operation: DENY_OAUTH_REQUEST_OPERATION,
    storedSchema: StoredDenyOauthRequestResponse,
    normalize: (value) => parseOrFail(z.string(), value, ['requestId']),
    hash: (id) => ({ requestId: id }),
    run: async (tx, _ctx, _userId, id) => {
      const pending = await pendingRequest(tx, id, browserBinding, now, true);
      await tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, pending.id));
      const redirectTo = authorizationResponseUrl(pending.redirectUri, { error: 'access_denied', state: pending.state, iss: pending.issuer });
      return { stored: { denied: true as const }, fresh: { redirectTo }, before: null, after: { client: pending.clientName } };
    },
  });
  return outcome.replayed ? { response: { redirectTo: null }, replayed: true } : { response: outcome.fresh, replayed: false };
}

const CodeRow = z.object({ codeChallenge: z.string(), redirectUri: z.string(), codeExpiresAt: z.date(), codeUsedAt: z.date().nullable() });

export async function exchangeOauthCode(
  db: Database,
  input: { readonly clientId: string; readonly code: string; readonly codeVerifier: string; readonly redirectUri: string; readonly resource: string | null },
  now: Date,
): Promise<OauthTokenOutcome> {
  return withSpan(SPAN_NAMES.oauthTokenExchange, INSTALLATION_SPAN, (span) =>
    inTransaction(db, async (tx): Promise<OauthTokenOutcome> => {
      const codeHash = hashOauthSecret(input.code);
      const [found] = await grantSelection(tx).where(eq(oauthGrants.codeHash, codeHash)).for('update', { of: oauthGrants });
      if (found === undefined) return { ok: false, error: 'invalid_grant' };
      const grant = grantOf(found);
      span.setAttribute(ATTRIBUTES.workspaceId, grant.workspaceId);
      const [codeRow] = await tx
        .select({ codeChallenge: oauthGrants.codeChallenge, redirectUri: oauthGrants.redirectUri, codeExpiresAt: oauthGrants.codeExpiresAt, codeUsedAt: oauthGrants.codeUsedAt })
        .from(oauthGrants)
        .where(eq(oauthGrants.codeHash, codeHash));
      const code = CodeRow.parse(codeRow);
      if (code.codeUsedAt !== null) {
        await revokeGrantTokens(tx, grant.workspaceId, [grant.grantId], now);
        return { ok: false, error: 'invalid_grant' };
      }
      await tx.update(oauthGrants).set({ codeUsedAt: now }).where(and(eq(oauthGrants.workspaceId, grant.workspaceId), eq(oauthGrants.id, grant.grantId)));
      const valid =
        code.codeExpiresAt > now &&
        grant.usable &&
        grant.clientId === input.clientId &&
        code.redirectUri === input.redirectUri &&
        pkceMatches(input.codeVerifier, code.codeChallenge);
      if (!valid) return { ok: false, error: 'invalid_grant' };
      if (input.resource !== null && !sameMcpResource(input.resource, grant.resource)) return { ok: false, error: 'invalid_target' };
      return { ok: true, tokens: await issueTokenPair(tx, grant, now) };
    }),
  );
}
