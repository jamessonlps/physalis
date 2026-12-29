import { ErrorResponse } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { z } from 'zod';
import { createMcpApp } from '../src/app.ts';
import type { Clock, McpDeps } from '../src/deps.ts';
import { createFakeCore, MCP_TOKEN_TEXT } from './fake-core.ts';

export function memoryLogger() {
  const lines: string[] = [];
  const logger = createLogger({ destination: { write: (line) => lines.push(line) } });
  return { logger, lines, text: () => lines.join('') };
}

export function movableClock(start: Date): Clock & { set(next: Date): void } {
  let current = start;
  return {
    now: () => current,
    set: (next) => {
      current = next;
    },
  };
}

export const T0 = new Date('2026-11-08T12:00:00.000Z');

export interface TestMcp {
  readonly app: ReturnType<typeof createMcpApp>;
  readonly logs: ReturnType<typeof memoryLogger>;
  readonly clock: ReturnType<typeof movableClock>;
  readonly deps: McpDeps;
}

export function createTestMcp(options: { core?: Partial<Core>; deps?: Partial<McpDeps> } = {}): TestMcp {
  const logs = memoryLogger();
  const clock = movableClock(T0);
  const deps: McpDeps = {
    core: createFakeCore(options.core),
    clock,
    logger: logs.logger,
    allowedOrigins: [],
    rateLimitPerMinute: 120,
    responseTokenLimit: 8000,
    ...options.deps,
  };
  return { app: createMcpApp(deps), logs, clock, deps };
}

export const MCP_HEADERS = {
  Authorization: `Bearer ${MCP_TOKEN_TEXT}`,
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
} as const;

export const MCP_URL = 'http://127.0.0.1:3001/mcp';

export function post(app: TestMcp['app'], body: unknown, headers: Record<string, string> = {}, url = MCP_URL): Promise<Response> {
  return Promise.resolve(app.request(url, { method: 'POST', headers: { ...MCP_HEADERS, ...headers }, body: JSON.stringify(body) }));
}

const TextContent = z.object({ type: z.literal('text'), text: z.string() });

export const ToolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.unknown()),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});
export type ToolResult = z.infer<typeof ToolResult>;

export function assertTextEqualsStructured(result: ToolResult): ToolResult {
  if (result.content.length !== 1) throw new Error(`the result must have exactly one content block, it has ${String(result.content.length)}`);
  const block = TextContent.safeParse(result.content[0]);
  if (!block.success) throw new Error('the only content block must be a text block');
  if (result.structuredContent === undefined) throw new Error('the result has no structuredContent');
  if (block.data.text !== JSON.stringify(result.structuredContent)) throw new Error('the text of the result is not the JSON of structuredContent');
  return result;
}

const RpcOk = z.object({ jsonrpc: z.literal('2.0'), id: z.number(), result: z.record(z.string(), z.unknown()) });
const RpcFail = z.object({ jsonrpc: z.literal('2.0'), id: z.number(), error: z.object({ code: z.number(), message: z.string() }) });

let nextId = 1;

export async function rpc(
  app: TestMcp['app'],
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  const response = await post(app, { jsonrpc: '2.0', id: (nextId += 1), method, params }, headers);
  const body: unknown = await response.json();
  const ok = RpcOk.safeParse(body);
  if (ok.success) return { result: ok.data.result, error: undefined };
  const fail = RpcFail.parse(body);
  return { result: undefined, error: fail.error };
}

export async function callTool(app: TestMcp['app'], name: string, args?: Record<string, unknown>, headers: Record<string, string> = {}): Promise<ToolResult> {
  const { result, error } = await rpc(app, 'tools/call', { name, ...(args === undefined ? {} : { arguments: args }) }, headers);
  if (result === undefined) throw new Error(`protocol error in ${name}: ${error.message}`);
  return assertTextEqualsStructured(ToolResult.parse(result));
}

export function errorOf(result: ToolResult) {
  return ErrorResponse.parse(result.structuredContent).error;
}

const ToolListing = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.object({ type: z.string(), properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() }),
  outputSchema: z.object({
    type: z.string(),
    anyOf: z.array(z.object({ type: z.string(), properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() })),
  }),
  annotations: z.object({ readOnlyHint: z.boolean() }),
});

export async function listTools(app: TestMcp['app']) {
  const { result } = await rpc(app, 'tools/list');
  return z.array(ToolListing).parse(result?.['tools']);
}

export function field<Schema extends z.ZodType>(result: ToolResult, key: string, schema: Schema): z.output<Schema> {
  return schema.parse(result.structuredContent?.[key]);
}

const Refs = z.array(z.object({ ref: z.string() }));
const Items = z.array(z.unknown());

export const refsOf = (result: ToolResult): string[] => field(result, 'items', Refs).map((item) => item.ref);
export const countOf = (result: ToolResult, key = 'items'): number => field(result, key, Items).length;
