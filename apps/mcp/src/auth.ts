import { MCP_TOKEN_PATTERN, OAUTH_ACCESS_TOKEN_PATTERN } from '@physalis/contracts';
import { createMiddleware } from 'hono/factory';
import type { McpDeps, McpEnv } from './deps.ts';
import { httpError } from './http-errors.ts';

const BEARER = /^Bearer (\S+)$/i;

export const MCP_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource/mcp';

export function mcpResourceOf(requestUrl: string): string {
  return `${new URL(requestUrl).origin}/mcp`;
}

function challengeOf(requestUrl: string): string {
  return `Bearer realm="physalis-mcp", resource_metadata="${new URL(requestUrl).origin}${MCP_RESOURCE_METADATA_PATH}"`;
}

export function requireMcpToken(deps: McpDeps) {
  return createMiddleware<McpEnv>(async (c, next) => {
    const header = c.req.header('Authorization');
    const token = header?.match(BEARER)?.[1];
    if (token === undefined) {
      return httpError(c, 401, 'unauthenticated', 'Send the MCP token in Authorization: Bearer.', { 'WWW-Authenticate': challengeOf(c.req.url) });
    }
    const now = deps.clock.now();
    const auth = MCP_TOKEN_PATTERN.test(token)
      ? await deps.core.authenticateMcpToken(token, now)
      : OAUTH_ACCESS_TOKEN_PATTERN.test(token)
        ? await deps.core.authenticateOauthAccessToken(token, mcpResourceOf(c.req.url), now)
        : null;
    if (auth === null) {
      return httpError(c, 401, 'unauthenticated', 'Invalid, revoked or expired MCP token.', {
        'WWW-Authenticate': `${challengeOf(c.req.url)}, error="invalid_token"`,
      });
    }
    c.set('auth', auth);
    await next();
    return undefined;
  });
}
