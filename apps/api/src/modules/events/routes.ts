import { EVENTS_MAX_QUEUED_FRAMES, EVENTS_MAX_STREAMS_PER_USER, EVENTS_PING_SECONDS, EVENTS_RETRY_AFTER_SECONDS } from '@physalis/contracts';
import { PersistenceError } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import { createMiddleware } from 'hono/factory';
import type { AppConfig, AppDeps, AppEnv, EventHub } from '../../platform/deps.ts';
import { errorResponse, EVENTS_UNAVAILABLE, ORIGIN_NOT_ALLOWED, TOO_MANY_EVENT_STREAMS } from '../../platform/http/errors.ts';
import { ERROR_RESPONSES, SESSION_SECURITY } from '../../platform/http/route-kit.ts';
import { ErrorResponseSchema } from '../../platform/http/schemas.ts';
import { LiveEventDataSchema } from './schemas.ts';

const TAGS = ['Realtime'];

const DESCRIPTION =
  'Answers `text/event-stream` (`Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`), one event per frame (`event:` and `data:` with the JSON, on a single line): ' +
  '`ready` (first frame, the listener is already active), `change` (`ws`, `kind` — `activity`, `notification`, `plan` or `links`, the extracted mentions of an item changed — and the row `id`, or the id of the item for `links`; only ids, never content: the screen re-reads through the normal routes), ' +
  '`resync` (the API lost the listener and got it back: notices may have been lost, re-read everything) and `bye` (`reason`: `session_ended` or `server_closing`; the server is about to close). ' +
  `A \`: ping\` comment every ${String(EVENTS_PING_SECONDS)} s keeps the connection alive, and on that tick the server revalidates the session (expired or revoked: \`bye\` and close). ` +
  'Frames carry no `id:` and the server ignores `Last-Event-ID`: when reconnecting, the client re-reads everything. ' +
  'The person\'s cookie session or `Authorization: Bearer` is valid; an MCP token or an agent session does not open it (401). ' +
  'An `Origin` outside `ALLOWED_ORIGINS`, or `Sec-Fetch-Site: cross-site`, is 403; without `Origin` (same-site GET) it passes. ' +
  `Each person has up to ${String(EVENTS_MAX_STREAMS_PER_USER)} open streams: the next one is 429 with \`Retry-After\`. ` +
  `A client that does not read and leaves more than ${String(EVENTS_MAX_QUEUED_FRAMES)} frames queued has its stream closed.`;

export const eventsRoute = createRoute({
  method: 'get',
  path: '/events',
  tags: TAGS,
  summary: 'Live change notices (SSE)',
  description: DESCRIPTION,
  security: SESSION_SECURITY,
  responses: {
    200: { description: 'The notice stream.', content: { 'text/event-stream': { schema: LiveEventDataSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    429: {
      description: `The person already has ${String(EVENTS_MAX_STREAMS_PER_USER)} open streams. \`Retry-After\` brings the seconds to wait.`,
      headers: z.object({ 'Retry-After': z.string().describe('Seconds until trying again.') }),
      content: { 'application/json': { schema: ErrorResponseSchema } },
    },
    500: ERROR_RESPONSES.internal,
    503: ERROR_RESPONSES.unavailable,
  },
});

export function eventsOriginGuard(config: AppConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const origin = c.req.header('Origin');
    const foreign = origin !== undefined && !config.allowedOrigins.includes(origin);
    if (foreign || c.req.header('Sec-Fetch-Site') === 'cross-site') return errorResponse(c, ORIGIN_NOT_ALLOWED);
    await next();
  });
}

export function eventsHandler(_deps: AppDeps, hub: EventHub): RouteHandler<typeof eventsRoute, AppEnv> {
  return async (c) => {
    let opened;
    try {
      opened = await hub.open({ user: c.get('user'), token: c.get('sessionToken'), signal: c.req.raw.signal });
    } catch (error) {
      if (error instanceof PersistenceError) return errorResponse(c, EVENTS_UNAVAILABLE);
      throw error;
    }
    if (opened.kind === 'closed') return errorResponse(c, EVENTS_UNAVAILABLE);
    if (opened.kind === 'too_many') {
      c.header('Retry-After', String(EVENTS_RETRY_AFTER_SECONDS));
      return errorResponse(c, TOO_MANY_EVENT_STREAMS);
    }
    return opened.response;
  };
}
