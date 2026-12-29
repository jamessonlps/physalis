import { OauthRegistrationRequest, scopeParamOf, scopesOfParam, type AuthorizeScreenError, type OauthErrorCode, type OauthTokenResponse } from '@physalis/contracts';
import {
  authorizationResponseUrl,
  canonicalMcpResource,
  clientOfMetadataDocument,
  isAcceptableRedirectUri,
  isClientMetadataUrl,
  isS256Challenge,
  metadataCacheSeconds,
  redirectHostOf,
  redirectUriMatches,
  type OauthClientRecord,
  type OauthTokenOutcome,
} from '@physalis/core';
import { createRateLimiter, MCP_RESOURCE_METADATA_PATH, mcpResourceOf } from '@physalis/mcp';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AppDeps, AppEnv } from '../../../platform/deps.ts';
import { errorResponse, ORIGIN_NOT_ALLOWED, type ErrorMapping } from '../../../platform/http/errors.ts';
import { authorizationServerMetadata, OAUTH_PATHS, protectedResourceMetadata } from './metadata.ts';

export const OAUTH_BROWSER_COOKIE = 'physalis_oauth_browser';

const BROWSER_BINDING = /^[A-Za-z0-9_-]{43}$/;

export const OAUTH_REGISTRATIONS_PER_MINUTE = 10;

export const OAUTH_AUTHORIZATIONS_PER_MINUTE = 30;

const OAUTH_BODY_LIMIT_BYTES = 16 * 1024;

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);

const HOST_NOT_ALLOWED: ErrorMapping = { status: 403, code: 'forbidden', message: 'Host not allowed.' };

function oauthError(c: Context<AppEnv>, status: ContentfulStatusCode, error: OauthErrorCode, description?: string): Response {
  return c.json(description === undefined ? { error } : { error, error_description: description }, status);
}

function screenError(c: Context<AppEnv>, error: AuthorizeScreenError): Response {
  return c.redirect(`/authorize?error=${error}`, 302);
}

function originOf(c: Context<AppEnv>): string {
  return new URL(c.req.url).origin;
}

const NodeBindings = z.object({ incoming: z.object({ socket: z.object({ remoteAddress: z.string() }) }) });

function clientAddressOf(c: Context<AppEnv>): string {
  const forwarded = (c.req.header('X-Forwarded-For') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .pop();
  if (forwarded !== undefined) return forwarded;
  const bindings = NodeBindings.safeParse(c.env);
  return bindings.success ? bindings.data.incoming.socket.remoteAddress : 'unknown';
}

async function formOf(c: Context<AppEnv>): Promise<(name: string) => string | null> {
  const type = c.req.header('Content-Type') ?? '';
  if (!type.toLowerCase().startsWith('application/x-www-form-urlencoded')) return () => null;
  const params = new URLSearchParams(await c.req.text());
  return (name) => {
    const value = params.get(name);
    return value === null || value === '' ? null : value;
  };
}

async function resolveClient(deps: AppDeps, clientId: string, now: Date): Promise<OauthClientRecord | null> {
  const known = await deps.core.findOauthClient(clientId, now);
  if (known !== null || !isClientMetadataUrl(clientId) || deps.oauthClientMetadata === undefined) return known;
  const fetched = await deps.oauthClientMetadata.fetch(clientId);
  if (!fetched.ok) return null;
  const client = clientOfMetadataDocument(clientId, fetched.document);
  if (client === null) return null;
  return deps.core.storeOauthMetadataClient({ clientId, ...client, cacheSeconds: metadataCacheSeconds(fetched.cacheControl) }, now);
}

function tokenResponse(c: Context<AppEnv>, outcome: OauthTokenOutcome): Response {
  if (!outcome.ok) return oauthError(c, 400, outcome.error);
  const body: OauthTokenResponse = {
    access_token: outcome.tokens.accessToken,
    token_type: 'Bearer',
    expires_in: outcome.tokens.expiresIn,
    refresh_token: outcome.tokens.refreshToken,
    scope: scopeParamOf(outcome.tokens.scopes),
  };
  c.header('Pragma', 'no-cache');
  return c.json(body, 200);
}

export function createOauthApp(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const registrations = createRateLimiter(OAUTH_REGISTRATIONS_PER_MINUTE, deps.clock);
  const authorizations = createRateLimiter(OAUTH_AUTHORIZATIONS_PER_MINUTE, deps.clock);

  const localOnly = createMiddleware<AppEnv>(async (c, next) => {
    if (!LOCAL_HOSTS.has(new URL(c.req.url).hostname)) return errorResponse(c, HOST_NOT_ALLOWED);
    if (c.req.method === 'POST' && c.req.header('Origin') !== undefined) return errorResponse(c, ORIGIN_NOT_ALLOWED);
    await next();
    return undefined;
  });
  app.use('/oauth/*', localOnly);
  app.use('/.well-known/*', localOnly);
  app.use(
    '/oauth/*',
    bodyLimit({ maxSize: OAUTH_BODY_LIMIT_BYTES, onError: (c) => c.json({ error: 'invalid_request', error_description: 'The request body is too large.' }, 413) }),
  );

  app.get('/.well-known/oauth-protected-resource', (c) => c.json(protectedResourceMetadata(originOf(c))));
  app.get(MCP_RESOURCE_METADATA_PATH, (c) => c.json(protectedResourceMetadata(originOf(c))));
  app.get('/.well-known/oauth-authorization-server', (c) => c.json(authorizationServerMetadata(originOf(c))));

  app.post(
    OAUTH_PATHS.register,
    createMiddleware<AppEnv>(async (c, next) => {
      const retryAfter = registrations.take(clientAddressOf(c));
      if (retryAfter !== null) {
        c.header('Retry-After', String(retryAfter));
        return oauthError(c, 429, 'temporarily_unavailable', 'Too many registrations. Try again shortly.');
      }
      await next();
      return undefined;
    }),
    async (c) => {
      const body: unknown = await c.req.json().catch(() => null);
      const parsed = OauthRegistrationRequest.safeParse(body);
      if (!parsed.success) return oauthError(c, 400, 'invalid_client_metadata', 'Public clients only, with 1 to 10 redirect URIs.');
      const redirectUris = parsed.data.redirect_uris;
      if (!redirectUris.every(isAcceptableRedirectUri)) {
        return oauthError(c, 400, 'invalid_redirect_uri', 'Redirect URIs are https, or http to localhost, 127.0.0.1 or [::1].');
      }
      const client = await deps.core.registerOauthClient({ clientName: parsed.data.client_name ?? redirectHostOf(redirectUris[0]), redirectUris }, deps.clock.now());
      return c.json(
        {
          client_id: client.clientId,
          client_id_issued_at: Math.floor(client.issuedAt.getTime() / 1000),
          client_name: client.clientName,
          redirect_uris: [...client.redirectUris],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        },
        201,
      );
    },
  );

  app.get(OAUTH_PATHS.authorize, async (c) => {
    const retryAfter = authorizations.take(clientAddressOf(c));
    if (retryAfter !== null) {
      c.header('Retry-After', String(retryAfter));
      return oauthError(c, 429, 'temporarily_unavailable', 'Too many authorization requests. Try again shortly.');
    }
    const query = (name: string) => {
      const value = c.req.query(name);
      return value === undefined || value === '' ? null : value;
    };
    const now = deps.clock.now();
    const clientId = query('client_id');
    if (clientId === null) return screenError(c, 'invalid_request');
    const client = await resolveClient(deps, clientId, now);
    if (client === null) return screenError(c, 'invalid_client');
    const redirectUri = query('redirect_uri');
    if (redirectUri === null || !redirectUriMatches(client.redirectUris, redirectUri)) return screenError(c, 'invalid_request');
    const issuer = originOf(c);
    const state = query('state');
    const back = (error: OauthErrorCode) => c.redirect(authorizationResponseUrl(redirectUri, { error, ...(state === null ? {} : { state }), iss: issuer }), 302);
    if (query('response_type') !== 'code') return back('unsupported_response_type');
    const challenge = query('code_challenge');
    if (query('code_challenge_method') !== 'S256' || challenge === null || !isS256Challenge(challenge)) return back('invalid_request');
    if (state === null || state.length > 1000) return back('invalid_request');
    const resource = query('resource');
    if (resource === null) return back('invalid_request');
    const expected = mcpResourceOf(c.req.url);
    if (canonicalMcpResource(resource) !== canonicalMcpResource(expected)) return back('invalid_target');
    const current = getCookie(c, OAUTH_BROWSER_COOKIE);
    const binding = current !== undefined && BROWSER_BINDING.test(current) ? current : randomBytes(32).toString('base64url');
    const requestId = await deps.core.createOauthRequest(
      { clientRef: client.ref, redirectUri, codeChallenge: challenge, state, resource: expected, issuer, requestedScopes: scopesOfParam(query('scope') ?? ''), browserBinding: binding },
      now,
    );
    setCookie(c, OAUTH_BROWSER_COOKIE, binding, { path: '/', httpOnly: true, sameSite: 'Lax', secure: deps.config.secureCookies, maxAge: 24 * 60 * 60 });
    return c.redirect(`/authorize?request=${requestId}`, 302);
  });

  app.post(OAUTH_PATHS.token, async (c) => {
    const field = await formOf(c);
    const grantType = field('grant_type');
    const clientId = field('client_id');
    const resource = field('resource');
    const now = deps.clock.now();
    if (grantType === 'authorization_code') {
      const code = field('code');
      const codeVerifier = field('code_verifier');
      const redirectUri = field('redirect_uri');
      if (clientId === null || code === null || codeVerifier === null || redirectUri === null) return oauthError(c, 400, 'invalid_request');
      return tokenResponse(c, await deps.core.exchangeOauthCode({ clientId, code, codeVerifier, redirectUri, resource }, now));
    }
    if (grantType === 'refresh_token') {
      const refreshToken = field('refresh_token');
      if (clientId === null || refreshToken === null) return oauthError(c, 400, 'invalid_request');
      return tokenResponse(c, await deps.core.refreshOauthTokens({ clientId, refreshToken, resource }, now));
    }
    return grantType === null ? oauthError(c, 400, 'invalid_request') : oauthError(c, 400, 'unsupported_grant_type');
  });

  app.post(OAUTH_PATHS.revoke, async (c) => {
    const token = (await formOf(c))('token');
    if (token === null) return oauthError(c, 400, 'invalid_request');
    await deps.core.revokeOauthToken(token, deps.clock.now());
    return c.body(null, 200);
  });

  return app;
}
