import type { ErrorCode, ErrorResponse } from '@physalis/contracts';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { McpEnv } from './deps.ts';

export function httpError(
  c: Context<McpEnv>,
  status: ContentfulStatusCode,
  code: ErrorCode,
  message: string,
  headers: Readonly<Record<string, string>> = {},
): Response {
  const body: ErrorResponse = { error: { code, message, traceId: c.get('mcpTraceId') } };
  return c.json(body, status, { ...headers });
}
