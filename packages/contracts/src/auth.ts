import './zod-runtime.ts';
import { z } from 'zod';
import { ActorId, UserId, WorkspaceId } from './ids.ts';
import { Locale } from './locale.ts';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1024;

export const SESSION_COOKIE_NAME = 'physalis_session';

export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const EmailAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .regex(/^[^\s@]+@[^\s@]+$/);

export const LoginInput = z.object({
  email: EmailAddress,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginInput = z.input<typeof LoginInput>;

export const AuthUser = z.object({
  id: UserId,
  email: z.string(),
  timezone: z.string(),
  locale: Locale,
});
export type AuthUser = z.infer<typeof AuthUser>;

export const WorkspaceSelfActor = z.object({ id: ActorId, name: z.string() });
export type WorkspaceSelfActor = z.infer<typeof WorkspaceSelfActor>;

export const WorkspaceSummary = z.object({
  id: WorkspaceId,
  name: z.string(),
  role: z.enum(['owner']),
  actor: WorkspaceSelfActor.nullable(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

export const MeResponse = z.object({
  user: AuthUser,
  workspaces: z.array(WorkspaceSummary),
});
export type MeResponse = z.infer<typeof MeResponse>;
export const LoginResponse = MeResponse;
export type LoginResponse = MeResponse;

export const AuthSession = z.object({
  token: z.string().regex(SESSION_TOKEN_PATTERN),
  expiresAt: z.date(),
});
export type AuthSession = z.infer<typeof AuthSession>;
