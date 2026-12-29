import {
  ApproveOauthRequestInput,
  CONNECTION_SCOPES,
  CreateConnectionInput,
  MCP_TOKEN_PATTERN,
  MCP_TOKEN_PREFIX,
  NAME_MAX_LENGTH,
  UpdateConnectionInput,
  validation,
  type AgentRoot,
  type ConnectionExpiresInDays,
  type ConnectionScope,
  type ValidationIssue,
} from '@physalis/contracts';
import { createHash, randomBytes } from 'node:crypto';
import { DomainFailure, normalizeText, parseOrFail } from '../../../shared/domain/index.ts';

export const CREATE_CONNECTION_OPERATION = 'create_connection';
export const UPDATE_CONNECTION_OPERATION = 'update_connection';
export const REVOKE_CONNECTION_OPERATION = 'revoke_connection';

export function generateMcpToken(): string {
  return `${MCP_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function isMcpToken(value: string): boolean {
  return MCP_TOKEN_PATTERN.test(value);
}

export function hashMcpToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function normalizeName(name: string, path: readonly string[], issues: ValidationIssue[]): string {
  return normalizeText(name, path, NAME_MAX_LENGTH, issues);
}

function failIfAny(issues: readonly ValidationIssue[]): void {
  if (issues.length > 0) throw new DomainFailure(validation(issues));
}

export function orderedScopes(scopes: readonly ConnectionScope[]): ConnectionScope[] {
  return CONNECTION_SCOPES.filter((scope) => scopes.includes(scope));
}

export interface NormalizedCreateConnection {
  readonly name: string;
  readonly scopes: readonly ConnectionScope[];
  readonly places: readonly AgentRoot[];
  readonly expiresInDays: ConnectionExpiresInDays;
}

export function normalizeCreateConnectionInput(value: unknown): NormalizedCreateConnection {
  const parsed = parseOrFail(CreateConnectionInput, value);
  const issues: ValidationIssue[] = [];
  const name = normalizeName(parsed.name, ['name'], issues);
  failIfAny(issues);
  return { name, scopes: orderedScopes(parsed.scopes), places: parsed.places, expiresInDays: parsed.expiresInDays };
}

export interface NormalizedApproveOauthRequest {
  readonly name: string;
  readonly scopes: readonly ConnectionScope[];
  readonly places: readonly AgentRoot[];
}

export function normalizeApproveOauthRequestInput(value: unknown): NormalizedApproveOauthRequest {
  const parsed = parseOrFail(ApproveOauthRequestInput, value);
  const issues: ValidationIssue[] = [];
  const name = normalizeName(parsed.name, ['name'], issues);
  failIfAny(issues);
  return { name, scopes: orderedScopes(parsed.scopes), places: parsed.places };
}

export interface NormalizedUpdateConnection {
  readonly name: string | null;
  readonly scopes: readonly ConnectionScope[] | null;
  readonly places: readonly AgentRoot[] | null;
}

export function normalizeUpdateConnectionInput(value: unknown): NormalizedUpdateConnection {
  const parsed = parseOrFail(UpdateConnectionInput, value);
  const issues: ValidationIssue[] = [];
  const name = parsed.name === undefined ? null : normalizeName(parsed.name, ['name'], issues);
  failIfAny(issues);
  return {
    name,
    scopes: parsed.scopes === undefined ? null : orderedScopes(parsed.scopes),
    places: parsed.places ?? null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function connectionExpiresAt(now: Date, days: ConnectionExpiresInDays): Date | null {
  return days === null ? null : new Date(now.getTime() + days * DAY_MS);
}
