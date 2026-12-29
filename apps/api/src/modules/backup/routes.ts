import {
  BACKUP_S3_SECRET_AAD,
  conflict,
  type BackupDestinationState,
  type BackupDestinationView,
  type ExecutionContext,
  type SealedBackupDestinationInput,
} from '@physalis/contracts';
import { sealSecret } from '@physalis/backup';
import { DomainFailure } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import { BackupFolderFailure } from './folder-browser.ts';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  BackupFolderListingSchema,
  BackupFolderQuerySchema,
  BackupOverviewSchema,
  RequestDestinationValidationResponseSchema,
  UpdateBackupDestinationInputSchema,
  UpdateBackupDestinationResponseSchema,
} from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const NO_STORE = z.object({ 'Cache-Control': z.literal('no-store') });

const TAGS = ['Backup'];

export const getBackupRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/backup',
  tags: TAGS,
  summary: 'Show the backup state',
  description:
    'The warning (`evaluation`: `level` and `reasons`), the last backup run and restore-drill run (`lastBackup` and `lastRestoreDrill`, or `null`), ' +
    'the destination (for a folder, `path`, relative to the root, and `rootLabel`, the root path on the host, or `null` when the root is not mounted in the API; for S3, only the non-secret fields and `hasSecret`), ' +
    'the destination validation and whether the backup service is active (`serviceActive`). ' +
    'The S3 secret never appears.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The backup state.', headers: NO_STORE, content: { 'application/json': { schema: BackupOverviewSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const updateBackupDestinationRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/backup/destination',
  tags: TAGS,
  summary: 'Change the backup destination',
  description:
    'Requires `Idempotency-Key`. The body is the folder (`{ "kind": "folder", "path": "a/b" }`, with `path` relative to the backups root, `""` by default) ' +
    'or S3-compatible storage, with `endpoint`, `region`, `bucket`, `prefix`, `forcePathStyle` and `accessKeyId`; ' +
    'for a folder, with the root mounted in the API, a `path` that exists but is not a folder of the root returns 422 `not_a_folder`, and one that does not exist yet is accepted: the backup service creates it on validation. ' +
    '`secretAccessKey` is only sent when it changes. The API seals the secret with the public key the backup service published (without it, 409 with `details.reason: backup_service_unavailable`) ' +
    'and never returns it. Without `secretAccessKey`, the stored secret is only kept if the other S3 fields are the same; otherwise, 422 with the field `secretAccessKey` and the code `required`. ' +
    'Changing the destination puts the validation back to `pending`. The same key with the same body repeats the response, with `Idempotency-Replayed: true`; with a different body, 409 `idempotency`. ' +
    'Only the person changes the destination: the MCP token gets 401.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: UpdateBackupDestinationInputSchema } } },
  },
  responses: {
    200: {
      description: 'The destination and the validation as they ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: NO_STORE.extend(ReplayedHeader.partial().shape),
      content: { 'application/json': { schema: UpdateBackupDestinationResponseSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    409: ERROR_RESPONSES.backupConflict,
    413: ERROR_RESPONSES.payloadTooLarge,
    415: ERROR_RESPONSES.unsupportedMediaType,
    422: ERROR_RESPONSES.backupDestinationValidation,
    500: ERROR_RESPONSES.internal,
  },
});

export const requestDestinationValidationRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/backup/destination/validation',
  tags: TAGS,
  summary: 'Request the validation of access to the destination',
  description:
    'Requires `Idempotency-Key`. Marks the validation as `pending`; the backup service picks it up on the next tick and stores the result, which `GET /backup` shows in `validation`. ' +
    'The same key repeats the stored response, with `Idempotency-Replayed: true`, without marking again or changing the request date; another key asks again and restarts the request. ' +
    'Only the person asks: the MCP token gets 401.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The pending validation; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: RequestDestinationValidationResponseSchema } },
    },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export const listBackupFoldersRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/backup/folders',
  tags: TAGS,
  summary: 'List the folders of the backups root',
  description:
    'The folder browser of the folder destination: the folders inside `path` (relative to the backups root, the root by default), folders only, without hidden ones, ' +
    'in order, up to 500 (`truncated` when there were more), with `parent` (`null` at the root). A symbolic link that points outside the root neither appears nor opens. ' +
    'The API only reads the root, mounted read-only; it never creates a folder. Only the person lists: the MCP token gets 401.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, query: BackupFolderQuerySchema },
  responses: {
    200: { description: 'The folders.', headers: NO_STORE, content: { 'application/json': { schema: BackupFolderListingSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.backupFolderNotFound,
    409: ERROR_RESPONSES.backupFolderUnreadable,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
    503: ERROR_RESPONSES.backupFolderUnavailable,
  },
});

function withRootLabel(deps: AppDeps, destination: BackupDestinationState): BackupDestinationView {
  return destination.kind === 'folder' ? { ...destination, rootLabel: deps.backupFolders?.rootLabel ?? null } : destination;
}

async function assertFolderChoice(deps: AppDeps, ctx: ExecutionContext, path: string): Promise<void> {
  if (deps.backupFolders === undefined) return;
  await deps.core.checkBackupAccess(ctx);
  let state;
  try {
    state = await deps.backupFolders.inspect(path);
  } catch (error) {
    if (error instanceof BackupFolderFailure) return;
    throw error;
  }
  if (state === 'not_folder') throw new BackupFolderFailure('not_a_folder');
}

async function sealed(
  deps: AppDeps,
  ctx: ExecutionContext,
  body: z.infer<typeof UpdateBackupDestinationInputSchema>,
): Promise<SealedBackupDestinationInput> {
  if (body.kind === 'folder') return body;
  const { secretAccessKey, ...fields } = body;
  if (secretAccessKey === undefined) return { ...fields, secretSealed: null };
  const publicKey = await deps.core.getBackupSealingKey(ctx);
  if (publicKey === null) throw new DomainFailure(conflict('backup_service_unavailable'));
  return { ...fields, secretSealed: sealSecret(publicKey, secretAccessKey, BACKUP_S3_SECRET_AAD) };
}

export function getBackupHandler(deps: AppDeps): RouteHandler<typeof getBackupRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const overview = await deps.core.getBackupOverview(ctx, deps.clock.now());
    c.header('Cache-Control', 'no-store');
    return c.json({ ...overview, destination: withRootLabel(deps, overview.destination) }, 200);
  };
}

export function updateBackupDestinationHandler(deps: AppDeps): RouteHandler<typeof updateBackupDestinationRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const body = c.req.valid('json');
    if (body.kind === 'folder') await assertFolderChoice(deps, ctx, body.path);
    const input = await sealed(deps, ctx, body);
    const { response, replayed } = await deps.core.updateBackupDestination(ctx, input, c.req.valid('header')['idempotency-key'], deps.clock.now());
    c.header('Cache-Control', 'no-store');
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json({ ...response, destination: withRootLabel(deps, response.destination) }, 200);
  };
}

export function requestDestinationValidationHandler(deps: AppDeps): RouteHandler<typeof requestDestinationValidationRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.requestDestinationValidation(ctx, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function listBackupFoldersHandler(deps: AppDeps): RouteHandler<typeof listBackupFoldersRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    await deps.core.checkBackupAccess(ctx);
    if (deps.backupFolders === undefined) throw new BackupFolderFailure('folder_browser_unavailable');
    const listing = await deps.backupFolders.list(c.req.valid('query').path);
    c.header('Cache-Control', 'no-store');
    return c.json(listing, 200);
  };
}
