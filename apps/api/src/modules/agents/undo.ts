import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { SESSION_READ_ERRORS, SessionParams } from './sessions.ts';
import { UndoAgentSessionPreviewSchema, UndoAgentSessionResponseSchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY } from '../../platform/http/route-kit.ts';

const EFFECTS =
  '`effect` says what happens to each task touched by the session: `archive` (created by the session: it is archived), `restore` (changed by the session: the fields go back to the value from before its first change), ' +
  '`preserve` (touched after the session: it stays as it is) or `conflict` (cannot be undone without a cascade: it stays as it is). ' +
  '`reason` is the reason code: `created_by_session`, `changed_by_session`, `changed_after_session`, `child_created_after`, `child_kept` or `dates_out_of_order`. ' +
  '`comments` brings the session comments, which are deleted (`delete`, `comment_by_session`), with an excerpt of the text; `containers`, the spaces, folders and lists created by the session, ' +
  'bottom-up: `archive` (they are left with no visible child) or `preserve` with `container_not_empty`. ' +
  '`docs` brings the docs the session touched: the doc it created is archived with its text (`created_by_session`); in a doc that already existed, the text the session wrote with `append_to_doc` and `edit_doc` ' +
  'goes back to the one from before it, through the version history (`restore` with `doc_text_by_session`), except the passages someone changed afterwards (`preserve` with `doc_text_changed_after`), ' +
  'both with `detail: { kind: doc_text, hunks }`, the number of passages (runs of top-level blocks); the text with no version to go back to stays (`preserve`, `doc_text_kept`). ' +
  'The text goes back in a few instants: the undo queues one `undo` operation per doc for the collaboration server, and the doc history shows the version that undid the session. ' +
  '`alreadyUndone` counts the tasks, comments, containers and docs already undone before.';

export const previewUndoRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/agent-sessions/{sessionId}/undo',
  tags: ['Agent sessions'],
  summary: 'Preview of undoing a work period',
  description: `Only the person sees the preview (the connection token does not open this API). Writes nothing and also works for a period that is still open. ${EFFECTS} A period that belongs to another workspace, or does not exist, returns 404.`,
  security: SESSION_SECURITY,
  request: { params: SessionParams },
  responses: {
    200: { description: 'The effect of the undo on each task touched in the period.', content: { 'application/json': { schema: UndoAgentSessionPreviewSchema } } },
    ...SESSION_READ_ERRORS,
  },
});

export const undoSessionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/agent-sessions/{sessionId}/undo',
  tags: ['Agent sessions'],
  summary: 'Undo what an agent did in a work period',
  description:
    'No body. Only the person undoes. A period still open is closed by the undo, in the same transaction: the next write of the connection opens another one. ' +
    'Applies in a single transaction, one compensation per task, and returns the effect applied to each one, with the title after the application. ' +
    `${EFFECTS} Requires the \`Idempotency-Key\` header: the same key with the same request returns the response of the first execution, with \`Idempotency-Replayed: true\`; ` +
    'with a different request, 409 with `details.reason: idempotency`. A period that belongs to another workspace, or does not exist, returns 404.',
  security: SESSION_SECURITY,
  request: { params: SessionParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The effect applied to each task; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: UndoAgentSessionResponseSchema } },
    },
    ...SESSION_READ_ERRORS,
    409: ERROR_RESPONSES.idempotencyConflict,
    413: ERROR_RESPONSES.payloadTooLarge,
  },
});

export function previewUndoHandler(deps: AppDeps): RouteHandler<typeof previewUndoRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, sessionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.previewUndoAgentSession(ctx, sessionId), 200);
  };
}

export function undoSessionHandler(deps: AppDeps): RouteHandler<typeof undoSessionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, sessionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.undoAgentSession(ctx, sessionId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
