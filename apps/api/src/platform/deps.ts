import type { AiRuntimeResolver } from '@physalis/ai';
import { SESSION_COOKIE_NAME, type AuthUser, type BackupFolderListing } from '@physalis/contracts';
import type { ApiCore } from '@physalis/core';
import type { createLogger } from '@physalis/telemetry';

export interface Clock {
  now(): Date;
}

export interface AppConfig {
  readonly allowedOrigins: readonly string[];
  readonly secureCookies: boolean;
  readonly validateResponses: boolean;
  readonly mcp: { readonly rateLimitPerMinute: number; readonly responseTokenLimit: number; readonly allowedOrigins: readonly string[] };
  readonly google: GoogleConfig | null;
}

export interface GoogleConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly issuer: string;
  readonly redirectUri: string;
  readonly secureCookie: boolean;
}

export type ApiLogger = ReturnType<typeof createLogger>;

export interface AppDeps {
  readonly core: ApiCore;
  readonly ai: AiRuntimeResolver;
  readonly clock: Clock;
  readonly config: AppConfig;
  readonly logger: ApiLogger;
  readonly events?: EventHub;
  readonly backupFolders?: BackupFolderBrowser;
  readonly oauthClientMetadata?: ClientMetadataFetcher;
}

export type ClientMetadataFetch = { readonly ok: true; readonly document: unknown; readonly cacheControl: string | null } | { readonly ok: false };

export interface ClientMetadataFetcher {
  fetch(url: string): Promise<ClientMetadataFetch>;
}

export interface AppEnv {
  Variables: {
    traceId: string;
    user: AuthUser;
    sessionToken: string;
  };
}

export const SESSION_COOKIE = SESSION_COOKIE_NAME;

export const BODY_LIMIT_BYTES = 1024 * 1024;

export type BackupFolderState = 'missing' | 'folder' | 'not_folder';

export interface BackupFolderBrowser {
  readonly rootLabel: string;
  list(path: string): Promise<BackupFolderListing>;
  inspect(path: string): Promise<BackupFolderState>;
}

export interface OpenStreamInput {
  readonly user: AuthUser;
  readonly token: string;
  readonly signal: AbortSignal;
}

export type OpenStreamResult =
  | { readonly kind: 'stream'; readonly response: Response }
  | { readonly kind: 'too_many' }
  | { readonly kind: 'closed' };

export interface EventHub {
  open(input: OpenStreamInput): Promise<OpenStreamResult>;
  close(): Promise<void>;
  streamCount(): number;
}
