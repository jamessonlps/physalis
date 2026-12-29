import { ATTACHMENT_MAX_BYTES } from '@physalis/contracts';
import { attachmentDisposition } from '@physalis/core';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { requireMcpToken } from './auth.ts';
import { MCP_BODY_LIMIT_BYTES, MCP_DOWNLOADS_PATH, MCP_PATH, MCP_UPLOADS_PATH, type McpDeps, type McpEnv } from './deps.ts';
import { errorLogFields, httpFilesErrorOf } from './errors.ts';
import { hostAndOriginGuard } from './guard.ts';
import { httpError } from './http-errors.ts';
import { tokenRateLimit } from './rate-limit.ts';
import { createToolServer } from './server.ts';
import { traceContext } from './trace-context.ts';

function declaredLength(value: string | undefined): number | null {
  if (value === undefined) return null;
  return /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

export function createMcpApp(deps: McpDeps) {
  const app = new Hono<McpEnv>();
  app.use(
    MCP_PATH,
    traceContext(),
    hostAndOriginGuard(deps.allowedOrigins),
    requireMcpToken(deps),
    tokenRateLimit(deps.rateLimitPerMinute, deps.clock),
  );
  app.use(MCP_UPLOADS_PATH, traceContext(), hostAndOriginGuard(deps.allowedOrigins));
  app.use(MCP_DOWNLOADS_PATH, async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
  });
  app.use(MCP_DOWNLOADS_PATH, traceContext(), hostAndOriginGuard(deps.allowedOrigins));
  app.onError((error, c) => {
    deps.logger.error({ trace_id: c.get('mcpTraceId'), ...errorLogFields(error) }, 'unexpected error in MCP');
    return httpError(c, 500, 'internal', 'Unexpected error. Try again.');
  });
  app.post(MCP_PATH, async (c) => {
    const server = createToolServer({
      deps,
      auth: c.get('auth'),
      traceId: c.get('mcpTraceId'),
      origin: new URL(c.req.url).origin,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true, maxRequestBodySize: MCP_BODY_LIMIT_BYTES });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });
  app.all(MCP_PATH, (c) => httpError(c, 405, 'not_found', '/mcp only accepts POST.', { Allow: 'POST' }));

  app.post(MCP_UPLOADS_PATH, async (c) => {
    const traceId = c.get('mcpTraceId');
    const contentLength = declaredLength(c.req.header('content-length'));
    if (contentLength !== null && contentLength > ATTACHMENT_MAX_BYTES) {
      return httpError(c, 413, 'payload_too_large', 'The file is over 25 MB.');
    }
    try {
      const response = await deps.core.agentUploadByTicket(
        c.req.param('ticket'),
        { contentType: c.req.header('content-type') ?? null, contentLength, body: c.req.raw.body ?? new Blob([]).stream() },
        { traceId, now: deps.clock.now() },
      );
      if (response === null) return httpError(c, 401, 'unauthenticated', 'Invalid, used or expired upload URL. Call begin_upload again.');
      return c.json({ ...response, trace_id: traceId }, 201);
    } catch (error) {
      const mapped = httpFilesErrorOf(error, traceId);
      if (mapped.unexpected) {
        deps.logger.error({ trace_id: traceId, ...errorLogFields(error) }, 'unexpected error in /mcp/uploads');
      }
      return c.json(mapped.body, mapped.status);
    }
  });
  app.all(MCP_UPLOADS_PATH, (c) => httpError(c, 405, 'not_found', '/mcp/uploads only accepts POST.', { Allow: 'POST' }));

  app.get(MCP_DOWNLOADS_PATH, async (c) => {
    if (c.req.method === 'HEAD') return httpError(c, 405, 'not_found', '/mcp/downloads only accepts GET: a HEAD request does not spend the URL, but it is not served.', { Allow: 'GET' });
    const traceId = c.get('mcpTraceId');
    try {
      const download = await deps.core.agentDownloadByTicket(c.req.param('ticket'), { traceId, now: deps.clock.now() });
      if (download === null) return httpError(c, 401, 'unauthenticated', 'Invalid, used or expired download URL. Call begin_download again.');
      const { file, body } = download;
      return c.body(body, 200, {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.sizeBytes),
        'Content-Disposition': attachmentDisposition(file.name),
      });
    } catch (error) {
      const mapped = httpFilesErrorOf(error, traceId);
      if (mapped.unexpected) {
        deps.logger.error({ trace_id: traceId, ...errorLogFields(error) }, 'unexpected error in /mcp/downloads');
      }
      return c.json(mapped.body, mapped.status);
    }
  });
  app.all(MCP_DOWNLOADS_PATH, (c) => httpError(c, 405, 'not_found', '/mcp/downloads only accepts GET.', { Allow: 'GET' }));
  return app;
}
