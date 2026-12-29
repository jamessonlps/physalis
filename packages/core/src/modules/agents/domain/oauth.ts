import {
  OAUTH_ACCESS_TOKEN_PATTERN,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_SECONDS,
  OAUTH_CODE_SECONDS,
  OAUTH_REFRESH_IDLE_DAYS,
  OAUTH_REFRESH_TOKEN_PATTERN,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REQUEST_MINUTES,
  OAUTH_UNUSED_CLIENT_HOURS,
} from '@physalis/contracts';
import { createHash, randomBytes } from 'node:crypto';

export const APPROVE_OAUTH_REQUEST_OPERATION = 'approve_oauth_request';
export const DENY_OAUTH_REQUEST_OPERATION = 'deny_oauth_request';

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const MCP_RESOURCE_PATH = '/mcp';

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname.toLowerCase());
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isAcceptableRedirectUri(value: string): boolean {
  const url = parseUrl(value);
  if (url === null || value.includes('#') || url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && isLoopbackHostname(url.hostname);
}

export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (!isAcceptableRedirectUri(requested)) return false;
  const asked = new URL(requested);
  return registered.some((candidate) => {
    if (candidate === requested) return true;
    const known = parseUrl(candidate);
    if (known === null || asked.protocol !== 'http:' || known.protocol !== 'http:' || !isLoopbackHostname(known.hostname)) return false;
    return known.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search;
  });
}

export function isLocalRedirectUri(value: string): boolean {
  const url = parseUrl(value);
  return url !== null && isLoopbackHostname(url.hostname);
}

export function redirectHostOf(value: string): string {
  return parseUrl(value)?.hostname ?? '';
}

export function canonicalMcpResource(value: string): string | null {
  const url = parseUrl(value);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  if (url.search !== '' || value.includes('#') || url.username !== '' || url.password !== '') return null;
  if (url.pathname !== MCP_RESOURCE_PATH && url.pathname !== `${MCP_RESOURCE_PATH}/`) return null;
  const host = isLoopbackHostname(url.hostname) ? '127.0.0.1' : url.hostname;
  return `${url.protocol}//${host}${url.port === '' ? '' : `:${url.port}`}${MCP_RESOURCE_PATH}`;
}

export function sameMcpResource(a: string, b: string): boolean {
  const canonical = canonicalMcpResource(a);
  return canonical !== null && canonical === canonicalMcpResource(b);
}

export function isS256Challenge(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier)) return false;
  return createHash('sha256').update(verifier).digest('base64url') === challenge;
}

export function generateOauthAccessToken(): string {
  return `${OAUTH_ACCESS_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function generateOauthRefreshToken(): string {
  return `${OAUTH_REFRESH_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function generateAuthorizationCode(): string {
  return randomBytes(32).toString('base64url');
}

export function generateRegisteredClientId(): string {
  return `jsc_${randomBytes(24).toString('base64url')}`;
}

export function hashOauthSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function isOauthAccessToken(value: string): boolean {
  return OAUTH_ACCESS_TOKEN_PATTERN.test(value);
}

export function isOauthRefreshToken(value: string): boolean {
  return OAUTH_REFRESH_TOKEN_PATTERN.test(value);
}

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;

export function accessTokenExpiresAt(now: Date): Date {
  return new Date(now.getTime() + OAUTH_ACCESS_TOKEN_SECONDS * SECOND_MS);
}

export function refreshTokenExpiresAt(now: Date): Date {
  return new Date(now.getTime() + OAUTH_REFRESH_IDLE_DAYS * DAY_MS);
}

export function codeExpiresAt(now: Date): Date {
  return new Date(now.getTime() + OAUTH_CODE_SECONDS * SECOND_MS);
}

export function requestExpiresAt(now: Date): Date {
  return new Date(now.getTime() + OAUTH_REQUEST_MINUTES * 60 * SECOND_MS);
}

export function unusedClientCutoff(now: Date): Date {
  return new Date(now.getTime() - OAUTH_UNUSED_CLIENT_HOURS * 60 * 60 * SECOND_MS);
}

export function authorizationResponseUrl(redirectUri: string, params: Readonly<Record<string, string>>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}
