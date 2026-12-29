import type {
  ActorId,
  AuthUser,
  ChangePasswordInput,
  ChangePasswordResponse,
  ExecutionContextInput,
  FirstAccessInput,
  IdentityLoginInput,
  ListActorsOutput,
  LoginInput,
  McpActor,
  MeResponse,
  RevokedCredentials,
  UpdateProfileInput,
  UserId,
  WorkspaceId,
  WorkspaceSummary,
} from '@physalis/contracts';

import type { CreateAccountInput, CreateAccountResult } from './account.ts';
import type { IdentityLoginResult, LoginResult, SetPasswordOptions } from './results.ts';
import type { AuthThrottle } from './throttle.ts';

export interface IdentityCoreBase {
  login(input: LoginInput, now: Date): Promise<LoginResult | null>;
  authenticate(token: string, now: Date): Promise<AuthUser | null>;
  listMcpActors(context: ExecutionContextInput): Promise<McpActor[]>;
  logout(token: string, now: Date): Promise<void>;
  setPassword(email: string, password: string, now: Date, options?: SetPasswordOptions): Promise<RevokedCredentials | null>;
  listWorkspaces(userId: UserId): Promise<WorkspaceSummary[]>;
  resolveActor(userId: UserId, workspaceId: WorkspaceId): Promise<ActorId | null>;
}

export interface IdentityCoreApi {
  createAccount(input: CreateAccountInput): Promise<CreateAccountResult>;
  readonly throttle: AuthThrottle;
  changePassword(userId: UserId, sessionToken: string, input: ChangePasswordInput, now: Date): Promise<ChangePasswordResponse>;
  updateProfile(userId: UserId, input: UpdateProfileInput): Promise<MeResponse>;
  firstAccessOpen(): Promise<boolean>;
  firstAccess(input: FirstAccessInput, now: Date): Promise<LoginResult | null>;
  loginWithIdentity(input: IdentityLoginInput, now: Date): Promise<IdentityLoginResult>;
  listActors(context: ExecutionContextInput): Promise<ListActorsOutput>;
}

export interface IdentityCore extends IdentityCoreBase, IdentityCoreApi {}
