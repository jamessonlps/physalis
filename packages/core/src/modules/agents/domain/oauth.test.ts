import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  accessTokenExpiresAt,
  authorizationResponseUrl,
  canonicalMcpResource,
  codeExpiresAt,
  generateAuthorizationCode,
  generateOauthAccessToken,
  generateOauthRefreshToken,
  generateRegisteredClientId,
  hashOauthSecret,
  isAcceptableRedirectUri,
  isLocalRedirectUri,
  isLoopbackHostname,
  isOauthAccessToken,
  isOauthRefreshToken,
  isS256Challenge,
  pkceMatches,
  redirectHostOf,
  redirectUriMatches,
  refreshTokenExpiresAt,
  requestExpiresAt,
  sameMcpResource,
  unusedClientCutoff,
} from './oauth.ts';

const NOW = new Date('2026-12-18T12:00:00.000Z');

describe('[core:oauth-redirect-rules] redirect URIs and the canonical resource', () => {
  it('[core:oauth-redirect-rules] a client may use https anywhere or plain http only to this computer, never with a fragment or credentials', () => {
    expect(isAcceptableRedirectUri('https://app.example/callback')).toBe(true);
    expect(isAcceptableRedirectUri('http://127.0.0.1:43123/callback')).toBe(true);
    expect(isAcceptableRedirectUri('http://localhost/callback')).toBe(true);
    expect(isAcceptableRedirectUri('http://[::1]:5000/cb')).toBe(true);
    expect(isAcceptableRedirectUri('http://app.example/callback')).toBe(false);
    expect(isAcceptableRedirectUri('http://127.0.0.1.nip.io/callback')).toBe(false);
    expect(isAcceptableRedirectUri('myapp://callback')).toBe(false);
    expect(isAcceptableRedirectUri('https://app.example/callback#frag')).toBe(false);
    expect(isAcceptableRedirectUri('https://user:pass@app.example/callback')).toBe(false);
    expect(isAcceptableRedirectUri('https://user@app.example/callback')).toBe(false);
    expect(isAcceptableRedirectUri('not a url')).toBe(false);
  });

  it('[core:oauth-redirect-rules] a loopback redirect matches on any port with the same host, path and query; https only when identical', () => {
    const registered = ['http://127.0.0.1:3000/callback', 'https://app.example/cb', 'garbage'];
    expect(redirectUriMatches(registered, 'http://127.0.0.1:3000/callback')).toBe(true);
    expect(redirectUriMatches(registered, 'http://127.0.0.1:54321/callback')).toBe(true);
    expect(redirectUriMatches(registered, 'http://127.0.0.1/callback')).toBe(true);
    expect(redirectUriMatches(registered, 'http://127.0.0.1:54321/other')).toBe(false);
    expect(redirectUriMatches(registered, 'http://127.0.0.1:54321/callback?x=1')).toBe(false);
    expect(redirectUriMatches(registered, 'http://localhost:3000/callback')).toBe(false);
    expect(redirectUriMatches(registered, 'https://app.example/cb')).toBe(true);
    expect(redirectUriMatches(registered, 'https://app.example:8443/cb')).toBe(false);
    expect(redirectUriMatches(registered, 'https://app.example/cb/')).toBe(false);
    expect(redirectUriMatches(registered, 'http://app.example/cb')).toBe(false);
    expect(redirectUriMatches(['https://localhost/cb'], 'http://localhost:9999/cb')).toBe(false);
    expect(redirectUriMatches(['http://app.example/cb'], 'http://localhost/cb')).toBe(false);
    expect(redirectUriMatches(['http://localhost:4000/cb?client=1'], 'http://localhost:5000/cb?client=1')).toBe(true);
  });

  it('[core:oauth-redirect-rules] the consent screen gets the host of the return and whether it is this computer', () => {
    expect(redirectHostOf('http://127.0.0.1:43123/callback')).toBe('127.0.0.1');
    expect(redirectHostOf('https://app.example/cb')).toBe('app.example');
    expect(redirectHostOf('nope')).toBe('');
    expect(isLocalRedirectUri('http://localhost:1/cb')).toBe(true);
    expect(isLocalRedirectUri('https://app.example/cb')).toBe(false);
    expect(isLocalRedirectUri('nope')).toBe(false);
    expect(isLoopbackHostname('LOCALHOST')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('10.0.0.1')).toBe(false);
  });

  it('[core:oauth-redirect-rules] localhost, 127.0.0.1 and [::1] on the same port are the same MCP resource; another port, path or server is not', () => {
    expect(canonicalMcpResource('http://localhost:8080/mcp')).toBe('http://127.0.0.1:8080/mcp');
    expect(canonicalMcpResource('http://[::1]:8080/mcp/')).toBe('http://127.0.0.1:8080/mcp');
    expect(canonicalMcpResource('http://127.0.0.1/mcp')).toBe('http://127.0.0.1/mcp');
    expect(canonicalMcpResource('https://physalis.example/mcp')).toBe('https://physalis.example/mcp');
    expect(sameMcpResource('http://localhost:8080/mcp', 'http://127.0.0.1:8080/mcp')).toBe(true);
    expect(sameMcpResource('http://[::1]:8080/mcp', 'http://localhost:8080/mcp/')).toBe(true);
    expect(sameMcpResource('http://127.0.0.1:8081/mcp', 'http://127.0.0.1:8080/mcp')).toBe(false);
    expect(sameMcpResource('https://127.0.0.1:8080/mcp', 'http://127.0.0.1:8080/mcp')).toBe(false);
    expect(sameMcpResource('http://other.example:8080/mcp', 'http://127.0.0.1:8080/mcp')).toBe(false);
    expect(sameMcpResource('nope', 'nope')).toBe(false);
    for (const value of ['http://127.0.0.1:8080/', 'http://127.0.0.1:8080/mcp/x', 'http://127.0.0.1:8080/mcp?x=1', 'http://127.0.0.1:8080/mcp#a', 'ftp://127.0.0.1/mcp', 'http://u:p@127.0.0.1/mcp', 'nope']) {
      expect(canonicalMcpResource(value)).toBeNull();
    }
  });
});

describe('PKCE, tokens and lifetimes of the authorization server', () => {
  it('only S256 challenges are accepted, and the verifier must hash to the challenge', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    expect(isS256Challenge(challenge)).toBe(true);
    expect(isS256Challenge(verifier.slice(0, 20))).toBe(false);
    expect(isS256Challenge(`${challenge.slice(0, 42)}=`)).toBe(false);
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches(`${verifier}x`, challenge)).toBe(false);
    expect(pkceMatches(verifier, verifier)).toBe(false);
    expect(pkceMatches('short', createHash('sha256').update('short').digest('base64url'))).toBe(false);
  });

  it('tokens, codes and client ids are random, prefixed where they are tokens, and only their sha256 is kept', () => {
    const access = generateOauthAccessToken();
    const refresh = generateOauthRefreshToken();
    expect(isOauthAccessToken(access)).toBe(true);
    expect(isOauthRefreshToken(refresh)).toBe(true);
    expect(isOauthAccessToken(refresh)).toBe(false);
    expect(isOauthRefreshToken(access)).toBe(false);
    expect(generateOauthAccessToken()).not.toBe(access);
    expect(generateAuthorizationCode()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateRegisteredClientId()).toMatch(/^jsc_[A-Za-z0-9_-]{32}$/);
    expect(hashOauthSecret(access)).toBe(createHash('sha256').update(access).digest('hex'));
  });

  it('one hour of access, 90 days of refresh, a minute of code, ten minutes of request and 24 hours for an unused client', () => {
    expect(accessTokenExpiresAt(NOW).toISOString()).toBe('2026-12-18T13:00:00.000Z');
    expect(refreshTokenExpiresAt(NOW).toISOString()).toBe('2027-03-18T12:00:00.000Z');
    expect(codeExpiresAt(NOW).toISOString()).toBe('2026-12-18T12:01:00.000Z');
    expect(requestExpiresAt(NOW).toISOString()).toBe('2026-12-18T12:10:00.000Z');
    expect(unusedClientCutoff(NOW).toISOString()).toBe('2026-12-17T12:00:00.000Z');
  });

  it('the return address keeps the query of the redirect URI and adds the response parameters', () => {
    const url = new URL(authorizationResponseUrl('http://127.0.0.1:5000/cb?client=1', { code: 'abc', state: 'xyz', iss: 'http://127.0.0.1:8080' }));
    expect(url.origin + url.pathname).toBe('http://127.0.0.1:5000/cb');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client: '1', code: 'abc', state: 'xyz', iss: 'http://127.0.0.1:8080' });
  });
});
