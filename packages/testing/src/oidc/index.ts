import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';

export interface FakeOidcProfile {
  readonly sub: string;
  readonly email: string | null;
  readonly email_verified?: unknown;
}

export const FAKE_OIDC_DEFECTS = [
  'nonce',
  'key',
  'iss',
  'aud',
  'expired',
  'token_without_id_token',
  'token_down',
  'jwks_down',
  'discovery_issuer',
  'discovery_down',
] as const;
export type FakeOidcDefect = (typeof FAKE_OIDC_DEFECTS)[number];

export type FakeOidcRoute = 'discovery' | 'jwks' | 'authorize' | 'token';

export interface FakeOidcOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly port?: number;
}

export interface FakeOidc {
  readonly issuer: string;
  setProfile(profile: FakeOidcProfile): void;
  setDefect(defect: FakeOidcDefect | null): void;
  calls(): Record<FakeOidcRoute, number>;
  resetCalls(): void;
  lastIdToken(): string | null;
  close(): Promise<void>;
}

const isDefect = (value: unknown): value is FakeOidcDefect => FAKE_OIDC_DEFECTS.some((defect) => defect === value);

function parseProfileRequest(value: unknown): { profile: FakeOidcProfile; defect: FakeOidcDefect | null } | null {
  if (typeof value !== 'object' || value === null) return null;
  const sub: unknown = Reflect.get(value, 'sub');
  const email: unknown = Reflect.get(value, 'email');
  const verified: unknown = Reflect.get(value, 'email_verified');
  const defect: unknown = Reflect.get(value, 'defect');
  if (typeof sub !== 'string' || !(email === null || typeof email === 'string')) return null;
  if (!(defect === undefined || defect === null || isDefect(defect))) return null;
  return {
    profile: verified === undefined ? { sub, email } : { sub, email, email_verified: verified },
    defect: defect === undefined || defect === null ? null : defect,
  };
}

interface PendingCode {
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly profile: FakeOidcProfile;
}

const BODY_LIMIT = 16 * 1024;

const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > BODY_LIMIT) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  response.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
  response.end(text);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function startFakeOidc(options: FakeOidcOptions): Promise<FakeOidc> {
  const signing = await generateKeyPair('RS256', { extractable: true });
  const intruder = await generateKeyPair('RS256');
  const kid = randomUUID();
  const jwk = { ...(await exportJWK(signing.publicKey)), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map<string, PendingCode>();
  const counters: Record<FakeOidcRoute, number> = { discovery: 0, jwks: 0, authorize: 0, token: 0 };
  let profile: FakeOidcProfile = { sub: `fake-${randomUUID()}`, email: null };
  let defect: FakeOidcDefect | null = null;
  let issuer = '';
  let lastIdToken: string | null = null;

  async function idToken(pending: PendingCode): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = { nonce: defect === 'nonce' ? `other-${pending.nonce}` : pending.nonce };
    if (pending.profile.email !== null) claims['email'] = pending.profile.email;
    if (pending.profile.email_verified !== undefined) claims['email_verified'] = pending.profile.email_verified;
    const key: CryptoKey = defect === 'key' ? intruder.privateKey : signing.privateKey;
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer(defect === 'iss' ? `${issuer}/other` : issuer)
      .setAudience(defect === 'aud' ? `other-${options.clientId}` : options.clientId)
      .setSubject(pending.profile.sub)
      .setIssuedAt(defect === 'expired' ? now - 7200 : now)
      .setExpirationTime(defect === 'expired' ? now - 3600 : now + 3600)
      .sign(key);
  }

  function authorize(url: URL, response: ServerResponse): void {
    const params = url.searchParams;
    const redirectUri = params.get('redirect_uri');
    const state = params.get('state');
    const nonce = params.get('nonce');
    const challenge = params.get('code_challenge');
    const scopes = (params.get('scope') ?? '').split(' ');
    if (
      params.get('client_id') !== options.clientId ||
      redirectUri !== options.redirectUri ||
      params.get('response_type') !== 'code' ||
      params.get('code_challenge_method') !== 'S256' ||
      challenge === null ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
      state === null ||
      nonce === null ||
      !scopes.includes('openid')
    ) {
      send(response, 400, 'invalid authorization request');
      return;
    }
    const code = randomBytes(24).toString('base64url');
    codes.set(code, { nonce, codeChallenge: challenge, profile });
    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    target.searchParams.set('state', state);
    send(response, 302, '', { location: target.toString() });
  }

  async function token(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (defect === 'token_down') {
      send(response, 503, { error: 'temporarily_unavailable' });
      return;
    }
    const body = await readBody(request);
    const form = new URLSearchParams(body ?? '');
    const code = form.get('code') ?? '';
    const pending = codes.get(code);
    codes.delete(code);
    const verifier = form.get('code_verifier');
    if (
      body === null ||
      pending === undefined ||
      form.get('grant_type') !== 'authorization_code' ||
      form.get('client_id') !== options.clientId ||
      form.get('client_secret') !== options.clientSecret ||
      form.get('redirect_uri') !== options.redirectUri ||
      verifier === null ||
      s256(verifier) !== pending.codeChallenge
    ) {
      send(response, 400, { error: 'invalid_grant' });
      return;
    }
    const tokens = { access_token: randomBytes(24).toString('base64url'), token_type: 'Bearer', expires_in: 3600 };
    if (defect === 'token_without_id_token') {
      send(response, 200, tokens);
      return;
    }
    lastIdToken = await idToken(pending);
    send(response, 200, { ...tokens, id_token: lastIdToken });
  }

  async function setFromRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request);
    const parsed = parseProfileRequest(body === null ? undefined : parseJson(body));
    if (parsed === null) {
      send(response, 400, 'invalid profile');
      return;
    }
    profile = parsed.profile;
    defect = parsed.defect;
    send(response, 204, '');
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', issuer);
    const route = `${request.method ?? 'GET'} ${url.pathname}`;
    switch (route) {
      case 'GET /.well-known/openid-configuration':
        counters.discovery += 1;
        if (defect === 'discovery_down') {
          send(response, 503, 'down');
          return;
        }
        send(response, 200, {
          issuer: defect === 'discovery_issuer' ? `${issuer}/other` : issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_post'],
        });
        return;
      case 'GET /jwks':
        counters.jwks += 1;
        if (defect === 'jwks_down') {
          send(response, 503, 'down');
          return;
        }
        send(response, 200, { keys: [jwk] });
        return;
      case 'GET /authorize':
        counters.authorize += 1;
        authorize(url, response);
        return;
      case 'POST /token':
        counters.token += 1;
        await token(request, response);
        return;
      case 'POST /__test/profile':
        await setFromRequest(request, response);
        return;
      default:
        send(response, 404, 'not found');
    }
  }

  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, 'fake provider failure');
      else response.end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the fake provider did not open a TCP port');
  issuer = `http://127.0.0.1:${String(address.port)}`;

  return {
    issuer,
    setProfile: (next) => {
      profile = next;
    },
    setDefect: (next) => {
      defect = next;
    },
    calls: () => ({ ...counters }),
    lastIdToken: () => lastIdToken,
    resetCalls: () => {
      Object.assign(counters, { discovery: 0, jwks: 0, authorize: 0, token: 0 });
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
