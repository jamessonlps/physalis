import { ConnectionSummary, CreateConnectionResponse, MCP_TOKEN_PATTERN, type ValidationIssue } from '@physalis/contracts';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  connectionExpiresAt,
  generateMcpToken,
  hashMcpToken,
  isMcpToken,
  normalizeApproveOauthRequestInput,
  normalizeCreateConnectionInput,
  normalizeUpdateConnectionInput,
  orderedScopes,
} from './agents.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001010';
const ACTOR = '019a0000-0000-7000-8000-000000001040';
const TOKEN_ID = '019a0000-0000-7000-8000-000000001060';
const NOW = new Date('2026-11-08T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const DECOMPOSED = 'Cafe\u0301';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

describe('[core:token-mcp] MCP token', () => {
  it('[core:token-mcp] the new token is psp_ and 32 random bytes in base64url, different every time', () => {
    const tokens = Array.from({ length: 20 }, () => generateMcpToken());

    for (const token of tokens) {
      expect(token).toMatch(MCP_TOKEN_PATTERN);
      expect(token.startsWith('psp_')).toBe(true);
      expect(Buffer.from(token.slice(4), 'base64url')).toHaveLength(32);
      expect(isMcpToken(token)).toBe(true);
    }
    expect(new Set(tokens).size).toBe(20);
  });

  it('[core:token-mcp] isMcpToken refuses a login token (no prefix), a wrong prefix, a wrong length and a character outside base64url', () => {
    const token = generateMcpToken();

    expect(isMcpToken(token.slice(4))).toBe(false);
    expect(isMcpToken(`jsx_${token.slice(4)}`)).toBe(false);
    expect(isMcpToken(token.slice(0, -1))).toBe(false);
    expect(isMcpToken(`${token}A`)).toBe(false);
    expect(isMcpToken(`psp_${'+'.repeat(43)}`)).toBe(false);
    expect(isMcpToken(`psp_${'a'.repeat(43)}`)).toBe(true);
    expect(isMcpToken('')).toBe(false);
  });

  it('[core:token-mcp] the stored hash is the sha256 in hexadecimal: 64 characters, not the token, the same for the same token', () => {
    const token = generateMcpToken();
    const hash = hashMcpToken(token);

    expect(hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token.slice(4, 20));
    expect(hashMcpToken(token)).toBe(hash);
    expect(hashMcpToken(generateMcpToken())).not.toBe(hash);
  });

  it('[core:token-mcp] the token text exists only in the creation response: the listing drops both token and hash', () => {
    const token = generateMcpToken();
    const summary = {
      id: TOKEN_ID,
      name: 'Claude Code',
      kind: 'token',
      client: null,
      agent: { id: ACTOR, name: 'Claude Code' },
      createdBy: { id: TOKEN_ID, name: 'Dev' },
      scopes: ['tasks:write'],
      places: [{ kind: 'workspace', path: [] }],
      createdAt: NOW.toISOString(),
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      openPeriod: null,
    };

    expect(CreateConnectionResponse.parse({ token, connection: summary }).token).toBe(token);
    const listed = ConnectionSummary.parse({ ...summary, token, tokenHash: hashMcpToken(token) });
    expect(listed).not.toHaveProperty('token');
    expect(listed).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain(hashMcpToken(token));
  });
});

describe('[core:connection-input] the connection request and edit', () => {
  it('[core:connection-input] the name goes to NFC, the scopes to the contract order, the places stay as asked and the validity is 90 days by default', () => {
    const normalized = normalizeCreateConnectionInput({
      name: DECOMPOSED,
      scopes: ['structure:write', 'tasks:write'],
      places: [{ kind: 'space', id: SPACE }, { kind: 'workspace' }],
    });
    expect(normalized).toEqual({
      name: 'Café',
      scopes: ['tasks:write', 'structure:write'],
      places: [{ kind: 'space', id: SPACE }, { kind: 'workspace' }],
      expiresInDays: 90,
    });
    expect(normalizeCreateConnectionInput({ name: 'X', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: null }).expiresInDays).toBeNull();
    expect(orderedScopes(['docs:archive', 'attachments:write', 'docs:write'])).toEqual(['attachments:write', 'docs:write', 'docs:archive']);
  });

  it('[core:connection-input] a name with NUL, a validity outside the options and no place are validation', () => {
    expect(issuesOf(() => normalizeCreateConnectionInput({ name: 'a\u0000b', scopes: [], places: [{ kind: 'workspace' }] }))[0]?.path).toEqual(['name']);
    expect(issuesOf(() => normalizeCreateConnectionInput({ name: 'X', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 7 }))[0]?.path).toEqual(['expiresInDays']);
    expect(issuesOf(() => normalizeCreateConnectionInput({ name: 'X', scopes: [], places: [] }))[0]?.path).toEqual(['places']);
  });

  it('[core:connection-input] the approval of an app follows the same rules, without validity', () => {
    expect(normalizeApproveOauthRequestInput({ name: DECOMPOSED, scopes: ['docs:write', 'tasks:write'], places: [{ kind: 'workspace' }] })).toEqual({
      name: 'Café',
      scopes: ['tasks:write', 'docs:write'],
      places: [{ kind: 'workspace' }],
    });
    expect(issuesOf(() => normalizeApproveOauthRequestInput({ name: 'a\u0000b', scopes: [], places: [{ kind: 'workspace' }] }))[0]?.path).toEqual(['name']);
    expect(issuesOf(() => normalizeApproveOauthRequestInput({ name: 'X', scopes: [], places: [] }))[0]?.path).toEqual(['places']);
  });

  it('[core:connection-input] the edit keeps only what changes, in order, and needs at least one field', () => {
    expect(normalizeUpdateConnectionInput({ name: DECOMPOSED })).toEqual({ name: 'Café', scopes: null, places: null });
    expect(normalizeUpdateConnectionInput({ scopes: ['docs:write', 'tasks:write'] })).toEqual({ name: null, scopes: ['tasks:write', 'docs:write'], places: null });
    expect(normalizeUpdateConnectionInput({ places: [{ kind: 'workspace' }] })).toEqual({ name: null, scopes: null, places: [{ kind: 'workspace' }] });
    expect(issuesOf(() => normalizeUpdateConnectionInput({}))).toEqual([{ path: [], code: 'custom' }]);
    expect(issuesOf(() => normalizeUpdateConnectionInput({ name: 'a\u0000b' }))[0]?.path).toEqual(['name']);
  });

  it('[core:connection-input] the validity ends the given number of days after the creation, or never', () => {
    expect(connectionExpiresAt(NOW, 30)).toEqual(new Date(NOW.getTime() + 30 * DAY));
    expect(connectionExpiresAt(NOW, 365)).toEqual(new Date(NOW.getTime() + 365 * DAY));
    expect(connectionExpiresAt(NOW, null)).toBeNull();
  });
});
