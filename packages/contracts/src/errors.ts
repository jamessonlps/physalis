import './zod-runtime.ts';
import { z } from 'zod';
import { ConnectionScope } from './agents.ts';
import { BRAIN_ABILITY_OFF } from './ai-settings.ts';

export const DOMAIN_RESOURCES = [
  'workspace',
  'actor',
  'space',
  'folder',
  'list',
  'status',
  'task',
  'doc',
  'connection',
  'agent_session',
  'tag',
  'field',
  'reminder',
  'notification',
  'comment',
  'checklist',
  'checklist_item',
  'ai_call',
  'link',
  'view',
  'file',
  'attachment',
  'plan',
  'conversation',
  'chat_message',
  'import',
  'golden_candidate',
  'pull_request',
  'oauth_request',
] as const;
export const DomainResource = z.enum(DOMAIN_RESOURCES);
export type DomainResource = z.infer<typeof DomainResource>;

export const CONFLICT_REASONS = [
  'idempotency',
  'revision',
  'order',
  'backup_service_unavailable',
  'ai_daily_limit',
  'ai_too_many_calls',
  'ai_policy_local_only',
  'ai_reservation_released',
] as const;
export const ConflictReason = z.enum(CONFLICT_REASONS);
export type ConflictReason = z.infer<typeof ConflictReason>;

export const ValidationIssue = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  code: z.string().min(1),
});
export type ValidationIssue = z.infer<typeof ValidationIssue>;

export const NotFoundError = z.object({ kind: z.literal('not_found'), resource: DomainResource });
export const ForbiddenError = z.object({
  kind: z.literal('forbidden'),
  code: z.literal(BRAIN_ABILITY_OFF).optional(),
  scope: ConnectionScope.optional(),
});
export const ConflictError = z.object({ kind: z.literal('conflict'), reason: ConflictReason });
export const ValidationError = z.object({
  kind: z.literal('validation'),
  issues: z.array(ValidationIssue).min(1),
});

export const DomainError = z.discriminatedUnion('kind', [
  NotFoundError,
  ForbiddenError,
  ConflictError,
  ValidationError,
]);
export type DomainError = z.infer<typeof DomainError>;
export type DomainErrorKind = DomainError['kind'];
export type NotFoundError = z.infer<typeof NotFoundError>;
export type ForbiddenError = z.infer<typeof ForbiddenError>;
export type ConflictError = z.infer<typeof ConflictError>;
export type ValidationError = z.infer<typeof ValidationError>;

export function notFound(resource: DomainResource): NotFoundError {
  return { kind: 'not_found', resource };
}

export function forbidden(code?: typeof BRAIN_ABILITY_OFF): ForbiddenError {
  return code === undefined ? { kind: 'forbidden' } : { kind: 'forbidden', code };
}

export function conflict(reason: ConflictReason): ConflictError {
  return { kind: 'conflict', reason };
}

export function missingScope(scope: ConnectionScope): ForbiddenError {
  return { kind: 'forbidden', scope };
}

export function validation(issues: readonly ValidationIssue[]): ValidationError {
  return { kind: 'validation', issues: [...issues] };
}
