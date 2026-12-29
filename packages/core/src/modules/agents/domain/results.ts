import type {
  BeginImportResponse,
  McpFileSummary,
  FinishImportResponse,
  ConnectionScope,
  ConnectionSummary,
  PlanDecisionResponse,
  PlanOutput,
  RecordImportNoteResponse,
  RequestImportRetryResponse,
  UndoAgentSessionResponse,
} from '@physalis/contracts';

export interface ProposePlanResult {
  readonly response: PlanOutput;
  readonly replayed: boolean;
}

export interface PlanDecisionResult {
  readonly response: PlanDecisionResponse;
  readonly replayed: boolean;
}

export interface AgentContentResult<Response> {
  readonly response: Response;
  readonly replayed: boolean;
}

export interface BeginImportResult {
  readonly response: BeginImportResponse;
  readonly replayed: boolean;
}

export interface RecordImportNoteResult {
  readonly response: RecordImportNoteResponse;
  readonly replayed: boolean;
}

export interface FinishImportResult {
  readonly response: FinishImportResponse;
  readonly replayed: boolean;
}

export interface RequestImportRetryResult {
  readonly response: RequestImportRetryResponse;
  readonly replayed: boolean;
}

export type CreateConnectionResult =
  | { readonly response: { readonly token: string; readonly connection: ConnectionSummary }; readonly replayed: false }
  | { readonly response: { readonly connection: ConnectionSummary }; readonly replayed: true };

export interface ConnectionResult {
  readonly response: ConnectionSummary;
  readonly replayed: boolean;
}

export interface UndoAgentSessionResult {
  readonly response: UndoAgentSessionResponse;
  readonly replayed: boolean;
}

export interface AgentDownload {
  readonly file: McpFileSummary;
  readonly body: ReadableStream<Uint8Array>;
}

export interface OauthClientRecord {
  readonly ref: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
}

export interface RegisteredOauthClient {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly issuedAt: Date;
}

export interface NewOauthRequest {
  readonly clientRef: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly state: string;
  readonly resource: string;
  readonly issuer: string;
  readonly requestedScopes: readonly ConnectionScope[];
  readonly browserBinding: string;
}

export type ApproveOauthRequestResult =
  | { readonly response: { readonly redirectTo: string; readonly connection: ConnectionSummary }; readonly replayed: false }
  | { readonly response: { readonly connection: ConnectionSummary }; readonly replayed: true };

export interface DenyOauthRequestResult {
  readonly response: { readonly redirectTo: string | null };
  readonly replayed: boolean;
}

export interface IssuedOauthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly scopes: readonly ConnectionScope[];
}

export type OauthTokenOutcome =
  | { readonly ok: true; readonly tokens: IssuedOauthTokens }
  | { readonly ok: false; readonly error: 'invalid_grant' | 'invalid_target' };
