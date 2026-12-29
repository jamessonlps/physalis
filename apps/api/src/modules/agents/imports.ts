import { ImportJobId, ImportNoteId } from '@physalis/contracts';
import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { GetLatestImportOutputSchema, RequestImportRetryResponseSchema } from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const ImportParams = WorkspaceParam.extend({ importId: ImportJobId });
const NoteParams = WorkspaceParam.extend({ noteId: ImportNoteId });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const RETRY_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
} as const;

const RETRY_NOTE =
  'No body. Only the failed notes are queued (an imported one does not count); the response says how many were queued (`queued`, 0 queues nothing). ' +
  'The worker imports the notes with the stored raw content, as the person who asked: the screen sees the end by re-reading the import (`attempts` goes up for each processed note). ' +
  'Requires the `Idempotency-Key` header: the same key returns the previous response, with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. ' +
  'An import or note that does not exist, or belongs to another workspace, returns 404.';

export const getLatestImportRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/imports/latest',
  tags: ['Imports'],
  summary: 'The most recent Obsidian import',
  description:
    'The most recent job of the workspace, with its notes (imported and failed, today\'s local place, the tags, the error code and the attempts) and only the `[[...]]` links that still have no target; ' +
    '`{ "job": null }` if there was never an import. A job the agent never closed shows as finished (`finishedAt`) when its session ends or expires. ' +
    'No pagination: the ceiling is the job `total` (5000 notes). Never returns the raw content of the notes.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The most recent job, or null.', content: { 'application/json': { schema: GetLatestImportOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const retryFailedImportRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/imports/{importId}/retry-failed',
  tags: ['Imports'],
  summary: 'Retry all the notes that failed',
  description: `Queues, in the \`import-retry\` queue, all the failed notes of the job (in batches of 100). ${RETRY_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: ImportParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The job and how many notes were queued; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: RequestImportRetryResponseSchema } },
    },
    ...RETRY_ERRORS,
  },
});

export const retryImportNoteRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/import-notes/{noteId}/retry',
  tags: ['Imports'],
  summary: 'Retry one note that failed',
  description: `Queues, in the \`import-retry\` queue, only this note (if it failed). ${RETRY_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: NoteParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The note job and how many notes were queued (0 or 1); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: RequestImportRetryResponseSchema } },
    },
    ...RETRY_ERRORS,
  },
});

export function getLatestImportHandler(deps: AppDeps): RouteHandler<typeof getLatestImportRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.getLatestImport(ctx, deps.clock.now()), 200);
  };
}

export function retryFailedImportHandler(deps: AppDeps): RouteHandler<typeof retryFailedImportRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, importId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.requestImportRetry(ctx, { importId }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function retryImportNoteHandler(deps: AppDeps): RouteHandler<typeof retryImportNoteRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, noteId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.requestImportRetry(ctx, { noteId }, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
