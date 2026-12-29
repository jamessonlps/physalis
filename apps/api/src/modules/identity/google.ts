import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import { AuthProviders, type GoogleSignInError } from '@physalis/contracts';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';
import type { AppDeps, AppEnv, GoogleConfig } from '../../platform/deps.ts';
import { recordLogin } from './metrics.ts';
import { errorLogFields, errorResponse, NO_SUCH_ROUTE } from '../../platform/http/errors.ts';
import { createGoogleOidc, OIDC_COOKIE, OIDC_COOKIE_MAX_AGE_SECONDS, OIDC_COOKIE_PATH, OidcFailure } from './google-oidc.ts';
import { setSessionCookie } from './auth.ts';
import { ERROR_RESPONSES } from '../../platform/http/route-kit.ts';

export const AuthProvidersSchema = AuthProviders.extend({}).openapi('AuthProviders');

const REDIRECT = { description: 'Redirects; the destination is in `Location`.', headers: { Location: { schema: { type: 'string' } } } } as const;

export const authProvidersRoute = createRoute({
  method: 'get',
  path: '/auth/providers',
  tags: ['Authentication'],
  summary: 'Say which external sign-in providers are on',
  description: 'Public. `google` is true only with GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET configured; the Sign in screen only shows the button then.',
  responses: {
    200: { description: 'The enabled providers.', content: { 'application/json': { schema: AuthProvidersSchema } } },
    500: ERROR_RESPONSES.internal,
  },
});

export const googleStartRoute = createRoute({
  method: 'get',
  path: '/auth/google/start',
  tags: ['Authentication'],
  summary: 'Start the sign-in with Google',
  description:
    'Public; the screen navigates here (never by fetch). Redirects to the Google `authorization_endpoint` with `state`, `nonce` and an S256 `code_challenge`, ' +
    'and delivers the single-use cookie `physalis_google_oidc` (HttpOnly, SameSite=Lax, Path=/api/auth/google, 10 minutes, sealed). ' +
    'Google down: redirects to `/sign-in?google=provider_unavailable`. Without Google configured: 404.',
  responses: {
    302: REDIRECT,
    404: ERROR_RESPONSES.notFound,
    500: ERROR_RESPONSES.internal,
  },
});

export const googleCallbackRoute = createRoute({
  method: 'get',
  path: '/auth/google/callback',
  tags: ['Authentication'],
  summary: 'Receive the return from Google',
  description:
    'Public; whoever arrives here is the browser, coming from Google with `code` and `state` (or `error`). Checks the flow cookie and the `state` before any call to Google or the database, ' +
    'exchanges the `code` (PKCE) and checks the `id_token` (signature, `iss`, `aud`, `exp` and `nonce`). Only someone who already has an account gets in: the `sub` already linked, or the verified email of an account ' +
    'without Google yet (which gets linked). Always deletes the flow cookie and answers 302: to `/` with the login `physalis_session` cookie, or to `/sign-in?google=<code>`, ' +
    'with the code `invalid_state`, `invalid_token`, `cancelled`, `email_not_verified`, `no_linked_account`, `first_access_open` or `provider_unavailable`. Without Google configured: 404.',
  responses: {
    302: REDIRECT,
    404: ERROR_RESPONSES.notFound,
    500: ERROR_RESPONSES.internal,
  },
});

export function authProvidersHandler(deps: AppDeps): RouteHandler<typeof authProvidersRoute, AppEnv> {
  return (c) => c.json({ google: deps.config.google !== null }, 200);
}

function flowCookie(google: GoogleConfig): CookieOptions {
  return { httpOnly: true, sameSite: 'Lax', secure: google.secureCookie, path: OIDC_COOKIE_PATH };
}

export function googleHandlers(deps: AppDeps): {
  start: RouteHandler<typeof googleStartRoute, AppEnv>;
  callback: RouteHandler<typeof googleCallbackRoute, AppEnv>;
} {
  const google = deps.config.google;
  if (google === null) {
    const absent = (c: Context<AppEnv>) => errorResponse(c, NO_SUCH_ROUTE);
    return { start: absent, callback: absent };
  }
  const oidc = createGoogleOidc(google);

  const refuse = (c: Context<AppEnv>, code: GoogleSignInError) => {
    deps.logger.warn({ trace_id: c.get('traceId'), code }, 'Google sign-in refused');
    return c.redirect(`/sign-in?google=${code}`, 302);
  };

  return {
    start: async (c) => {
      try {
        const { location, cookie } = await oidc.start(deps.clock.now());
        setCookie(c, OIDC_COOKIE, cookie, { ...flowCookie(google), maxAge: OIDC_COOKIE_MAX_AGE_SECONDS });
        return c.redirect(location, 302);
      } catch {
        return refuse(c, 'provider_unavailable');
      }
    },
    callback: async (c) => {
      const now = deps.clock.now();
      const cookie = getCookie(c, OIDC_COOKIE);
      deleteCookie(c, OIDC_COOKIE, flowCookie(google));
      try {
        const identity = await oidc.finish(c.req.query(), cookie, now);
        const result = await deps.core.loginWithIdentity(identity, now);
        if (result.kind === 'refused') {
          recordLogin('google', 'failed');
          return refuse(c, result.reason);
        }
        recordLogin('google', 'ok');
        setSessionCookie(deps, c, result.session, now);
        return c.redirect('/', 302);
      } catch (error) {
        recordLogin('google', 'failed');
        if (error instanceof OidcFailure) return refuse(c, error.code);
        deps.logger.error({ trace_id: c.get('traceId'), code: 'provider_unavailable', ...errorLogFields(error) }, 'unexpected failure on the Google return');
        return c.redirect('/sign-in?google=provider_unavailable', 302);
      }
    },
  };
}
