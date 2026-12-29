import type { ConnectionAuth } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import type { createLogger } from '@physalis/telemetry';

export const MCP_PATH = '/mcp';

export const MCP_UPLOADS_PREFIX = '/mcp/uploads';

export const MCP_UPLOADS_PATH = `${MCP_UPLOADS_PREFIX}/:ticket`;

export const MCP_DOWNLOADS_PREFIX = '/mcp/downloads';

export const MCP_DOWNLOADS_PATH = `${MCP_DOWNLOADS_PREFIX}/:ticket`;

export const MCP_BODY_LIMIT_BYTES = 1024 * 1024;

export interface Clock {
  now(): Date;
}

export type McpLogger = ReturnType<typeof createLogger>;

export interface McpDeps {
  readonly core: Core;
  readonly clock: Clock;
  readonly logger: McpLogger;
  readonly allowedOrigins: readonly string[];
  readonly rateLimitPerMinute: number;
  readonly responseTokenLimit: number;
}

export interface McpEnv {
  Variables: {
    traceId?: string;
    mcpTraceId: string;
    auth: ConnectionAuth;
  };
}
