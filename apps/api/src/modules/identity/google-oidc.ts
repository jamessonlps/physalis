import { IdentityLoginInput, type GoogleSignInError, type ParsedIdentityLoginInput } from '@physalis/contracts';
import type * as Jose from 'jose';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { GoogleConfig } from '../../platform/deps.ts';
import { isProviderUrl } from '../../platform/provider-url.ts';

export const OIDC_COOKIE = 'physalis_google_oidc';
export const OIDC_COOKIE_PATH = '/api/auth/google';
export const OIDC_COOKIE_MAX_AGE_SECONDS = 600;

export const PROVIDER_TIMEOUT_MS = 5000;
export const PROVIDER_RESPONSE_LIMIT_BYTES = 64 * 1024;
export const DISCOVERY_TTL_MS = 60 * 60 * 1000;

export class OidcFailure extends Error {
  override readonly name = 'OidcFailure';
  readonly code: GoogleSignInError;
  constructor(code: GoogleSignInError) {
    super(code);
    this.code = code;
  }
}

export async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > PROVIDER_RESPONSE_LIMIT_BYTES) {
      await reader.cancel();
      throw new OidcFailure('provider_unavailable');
    }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchProvider(url: string, init: RequestInit = {}): Promise<{ readonly status: number; readonly body: string }> {
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
    return { status: response.status, body: await readLimited(response) };
  } catch {
    throw new OidcFailure('provider_unavailable');
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const ProviderUrl = z.string().refine(isProviderUrl);
const Discovery = z.object({ issuer: z.string(), authorization_endpoint: ProviderUrl, token_endpoint: ProviderUrl, jwks_uri: ProviderUrl });
type Discovery = z.infer<typeof Discovery>;
const TokenResponse = z.object({ id_token: z.string().min(1) });
const FlowState = z.object({ state: z.string(), nonce: z.string(), verifier: z.string(), expiresAt: z.number() });
type FlowState = z.infer<typeof FlowState>;

export interface CallbackQuery {
  readonly state?: string | undefined;
  readonly code?: string | undefined;
  readonly error?: string | undefined;
}

export interface GoogleOidc {
  start(now: Date): Promise<{ readonly location: string; readonly cookie: string }>;
  finish(query: CallbackQuery, cookie: string | undefined, now: Date): Promise<ParsedIdentityLoginInput>;
}

const random = (): string => randomBytes(32).toString('base64url');
const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
const SEALED = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/;

interface Discovered {
  readonly at: number;
  readonly discovery: Discovery;
  readonly jwks: ReturnType<typeof Jose.createRemoteJWKSet>;
}

export function createGoogleOidc(config: GoogleConfig): GoogleOidc {
  const sealKey = createHmac('sha256', config.clientSecret).update('physalis_google_oidc/v1').digest();
  const mac = (body: string): Buffer => createHmac('sha256', sealKey).update(body).digest();
  let cached: Discovered | null = null;
  let consumed = new Map<string, number>();

  function seal(flow: FlowState): string {
    const body = Buffer.from(JSON.stringify(flow)).toString('base64url');
    return `${body}.${mac(body).toString('base64url')}`;
  }

  function unseal(value: string | undefined, now: Date): FlowState | null {
    if (value === undefined || !SEALED.test(value)) return null;
    const body = value.slice(0, -44);
    if (!timingSafeEqual(Buffer.from(mac(body).toString('base64url')), Buffer.from(value.slice(-43)))) return null;
    const flow = FlowState.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    return flow.expiresAt > now.getTime() ? flow : null;
  }

  async function discover(now: Date): Promise<Discovered> {
    if (cached !== null && now.getTime() - cached.at < DISCOVERY_TTL_MS) return cached;
    const response = await fetchProvider(`${config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
    const parsed = Discovery.safeParse(parseJson(response.body));
    if (response.status !== 200 || !parsed.success || parsed.data.issuer !== config.issuer) throw new OidcFailure('provider_unavailable');
    const jose = await import('jose');
    const jwks = jose.createRemoteJWKSet(new URL(parsed.data.jwks_uri), {
      timeoutDuration: PROVIDER_TIMEOUT_MS * 2,
      [jose.customFetch]: async (url: string) => {
        const keys = await fetchProvider(url);
        if (keys.status !== 200) throw new OidcFailure('provider_unavailable');
        return new Response(keys.body, { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    cached = { at: now.getTime(), discovery: parsed.data, jwks };
    return cached;
  }

  async function exchange(discovery: Discovery, code: string, verifier: string): Promise<string> {
    const response = await fetchProvider(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code_verifier: verifier,
      }),
    });
    if (response.status >= 500) throw new OidcFailure('provider_unavailable');
    const parsed = TokenResponse.safeParse(parseJson(response.body));
    if (response.status !== 200 || !parsed.success) throw new OidcFailure('invalid_token');
    return parsed.data.id_token;
  }

  async function verify(found: Discovered, idToken: string, nonce: string, now: Date): Promise<ParsedIdentityLoginInput> {
    const jose = await import('jose');
    let payload: Jose.JWTPayload;
    try {
      ({ payload } = await jose.jwtVerify(idToken, found.jwks, {
        issuer: config.issuer,
        audience: config.clientId,
        algorithms: ['RS256'],
        currentDate: now,
        requiredClaims: ['exp', 'sub', 'nonce'],
      }));
    } catch (error) {
      throw error instanceof OidcFailure ? error : new OidcFailure('invalid_token');
    }
    if (payload['nonce'] !== nonce) throw new OidcFailure('invalid_token');
    const verified = payload['email_verified'];
    const identity = IdentityLoginInput.safeParse({
      provider: 'google',
      subject: payload.sub,
      email: payload['email'] ?? null,
      emailVerified: verified === true || verified === 'true',
    });
    if (!identity.success) throw new OidcFailure('invalid_token');
    return identity.data;
  }

  return {
    async start(now) {
      const { discovery } = await discover(now);
      const flow: FlowState = { state: random(), nonce: random(), verifier: random(), expiresAt: now.getTime() + OIDC_COOKIE_MAX_AGE_SECONDS * 1000 };
      const location = new URL(discovery.authorization_endpoint);
      location.searchParams.set('response_type', 'code');
      location.searchParams.set('client_id', config.clientId);
      location.searchParams.set('redirect_uri', config.redirectUri);
      location.searchParams.set('scope', 'openid email');
      location.searchParams.set('state', flow.state);
      location.searchParams.set('nonce', flow.nonce);
      location.searchParams.set('code_challenge', s256(flow.verifier));
      location.searchParams.set('code_challenge_method', 'S256');
      location.searchParams.set('prompt', 'select_account');
      return { location: location.toString(), cookie: seal(flow) };
    },

    async finish(query, cookie, now) {
      const flow = unseal(cookie, now);
      if (flow === null || query.state !== flow.state || consumed.has(flow.state)) throw new OidcFailure('invalid_state');
      consumed = new Map([...consumed].filter(([, expiresAt]) => expiresAt > now.getTime()));
      consumed.set(flow.state, flow.expiresAt);
      if (query.error !== undefined) throw new OidcFailure('cancelled');
      if (query.code === undefined) throw new OidcFailure('invalid_token');
      const found = await discover(now);
      const idToken = await exchange(found.discovery, query.code, flow.verifier);
      return verify(found, idToken, flow.nonce, now);
    },
  };
}
