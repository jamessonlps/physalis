import { IDEMPOTENCY_KEY_MAX_LENGTH, IdempotencyKey, notFound, WorkspaceId, type ExecutionContext } from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { AppDeps, AppEnv } from '../deps.ts';
import { ErrorResponseSchema } from './schemas.ts';

export function repeatable<Item extends z.ZodType>(item: Item) {
  return z.union([item, z.array(item)]).transform((value): z.output<Item>[] => (Array.isArray(value) ? value : [value]));
}

function errorContent(description: string) {
  return { description, content: { 'application/json': { schema: ErrorResponseSchema } } } as const;
}

export const ERROR_RESPONSES = {
  unauthenticated: errorContent('No valid session, or wrong email and password on the login.'),
  forbidden: errorContent('Forbidden: origin not allowed on a request that changes state, or an actor without access to the workspace.'),
  notFound: errorContent('Resource not found, including one in a workspace the person is not a member of.'),
  conflict: errorContent(
    'Conflict: `details.reason` is `idempotency` (the key was already used with a different request) or `revision` (the expected revision is not the current one).',
  ),
  reorderConflict: errorContent(
    'Conflict: `details.reason` is `idempotency` (the key was already used with a different request), `revision` (the expected revision is not the current one) ' +
      'or `order` (a neighbor is no longer in the destination column, or `beforeTaskId` ended up after `afterTaskId`).',
  ),
  statusReorderConflict: errorContent(
    'Conflict: `details.reason` is `idempotency` (the key was already used with a different request) or `order` (a neighbor is no longer in the status group, ' +
      'or `beforeStatusId` ended up after `afterStatusId`).',
  ),
  structureReorderConflict: errorContent(
    'Conflict: `details.reason` is `idempotency` (the key was already used with a different request) or `order` (a neighbor is not a visible sibling of the ' +
      'same kind in the destination, is the moved item itself, the two neighbors are the same, or `before*` ended up after `after*`).',
  ),
  backupConflict: errorContent(
    'Conflict: `details.reason` is `idempotency` (the key was already used with a different request) or `backup_service_unavailable` (the backup service has not published the key that seals the destination secret yet).',
  ),
  idempotencyConflict: errorContent('Conflict: `details.reason` is `idempotency` (the key was already used with a different request).'),
  aiConflict: errorContent(
    'Conflict: `details.reason` is `ai_daily_limit` (the provider daily spending cap was reached), `ai_too_many_calls` (too many calls in progress on the provider) ' +
      'or `ai_policy_local_only` (the space is local-only and no local model is chosen: nothing goes to the cloud). The model was not called.',
  ),
  aiFailed: errorContent(
    'The AI gave no result: `code` is `ai_failed` and `details.aiFailure` says why (`provider_auth`, `provider_rate_limit`, `provider_unavailable`, `timeout`, `provider_error`, ' +
      '`not_configured` or `invalid_output`). Nothing was written; repeating spends the quota, so the API does not repeat on its own.',
  ),
  rateLimited: {
    description:
      'Too many refused attempts (login with the same email, the person\'s current password or first access): blocked for a few minutes, without checking the password. `Retry-After` brings the seconds to wait.',
    headers: z.object({ 'Retry-After': z.string().describe('Seconds until the block ends.') }),
    content: { 'application/json': { schema: ErrorResponseSchema } },
  },
  payloadTooLarge: errorContent('Request body over 1 MB.'),
  unsupportedMediaType: errorContent('The body is not application/json.'),
  fileTooLarge: errorContent('The file is over 25 MB (by `Content-Length` or during the upload): `code` is `payload_too_large`.'),
  lengthMismatch: errorContent('The body ended before the `Content-Length`, or the request has invalid fields: the body brings the field paths in `details.issues`.'),
  storageUnavailable: errorContent('The file storage did not respond (or is turned off): `code` is `storage_unavailable`; retrying is up to the screen.'),
  validation: errorContent('Invalid request: the body brings the field paths in `details.issues`.'),
  backupDestinationValidation: errorContent(
    'Invalid request: the body brings the field paths in `details.issues`. For a folder, with the root mounted, a `path` that exists but is not a folder inside the root ' +
      '(a file, a broken link or a link pointing outside) gives the code `not_a_folder` on the field `body.path`.',
  ),
  backupFolderNotFound: errorContent('The folder does not exist inside the root (or is a symbolic link pointing outside it): `code` is `not_found` and `details.issues[0].code` is `folder_not_found`.'),
  backupFolderUnreadable: errorContent('The folder exists, but could not be read: `code` is `conflict` and `details.issues[0].code` is `folder_unreadable`.'),
  backupFolderUnavailable: errorContent(
    'The backups root is not mounted in the API (dev and simulated): `code` is `unavailable` and `details.issues[0].code` is `folder_browser_unavailable`.',
  ),
  unavailable: errorContent('The database did not respond within the 2-second deadline; the `traceId` leads to the trace.'),
  internal: errorContent('Unexpected error, with no internal details; the `traceId` leads to the trace.'),
} as const;

export const TASK_READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const SESSION_SECURITY = [{ cookieAuth: [] }, { bearerAuth: [] }];

export const IdempotencyHeader = z.object({
  'idempotency-key': IdempotencyKey.describe(
    `Idempotency-Key header: 1 to ${String(IDEMPOTENCY_KEY_MAX_LENGTH)} visible ASCII characters.`,
  ),
});

export const ReplayedHeader = z.object({ 'Idempotency-Replayed': z.literal('true') });

export const WorkspaceParam = z.object({ workspaceId: WorkspaceId });

export async function executionContext(deps: AppDeps, c: Context<AppEnv>, workspaceId: WorkspaceId): Promise<ExecutionContext> {
  const actorId = await deps.core.resolveActor(c.get('user').id, workspaceId);
  if (actorId === null) throw new DomainFailure(notFound('workspace'));
  return { workspaceId, actorId, traceId: c.get('traceId') };
}

export const MOVE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.structureReorderConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const MOVE_NOTE =
  'Only the person moves (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, ' +
  'with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. There is no expected revision. ' +
  'The neighbors are required and nullable: `before*` is the sibling that sits right before the item, `after*` the one right after it, null at the ends; ' +
  'a neighbor that is not a visible sibling of the same kind in the destination, the item itself, the two equal or out of order are 409 `order`. ' +
  'Moving between spaces whose AI policies differ requires `aiPolicyChange` with the change the person confirmed (`from` and `to`); absent or different ' +
  'from the policies in the database is 422 `ai_policy_change_unconfirmed` at `aiPolicyChange`. The same place and the same order write no activity. ' +
  'The position does not leave the API.';
