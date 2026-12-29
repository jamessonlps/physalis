import { request as httpRequest } from 'node:http';
import type { ApiCore, JobQueue } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ErrorResponse } from '@physalis/contracts';
import { z } from 'zod';
import { createApp } from '../src/app.ts';
import type { AppConfig, ClientMetadataFetcher, Clock } from '../src/platform/deps.ts';
import { listen, type RunningServer } from '../src/platform/server.ts';
import { memoryLogger, ORIGIN, TEST_AI } from './fake-core.ts';

export interface RunningApi {
  readonly server: RunningServer;
  readonly port: number;
  readonly mcpUrl: string;
  readonly logs: ReturnType<typeof memoryLogger>;
  close(): Promise<void>;
}

export async function startApi(
  core: ApiCore,
  clock: Clock,
  mcp: Partial<AppConfig['mcp']> = {},
  options: { readonly oauthClientMetadata?: ClientMetadataFetcher } = {},
): Promise<RunningApi> {
  const logs = memoryLogger();
  const app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 1000, responseTokenLimit: 8000, allowedOrigins: [], ...mcp }, google: null },
    logger: logs.logger,
    ...(options.oauthClientMetadata === undefined ? {} : { oauthClientMetadata: options.oauthClientMetadata }),
  });
  const server = await listen(app, { port: 0, host: '127.0.0.1' });
  return { server, port: server.port, mcpUrl: `http://127.0.0.1:${String(server.port)}/mcp`, logs, close: () => server.close() };
}

export interface RecordedJob {
  readonly queue: string;
  readonly payload: unknown;
}

export function recordingJobQueue(): JobQueue & { readonly jobs: RecordedJob[] } {
  const jobs: RecordedJob[] = [];
  return {
    jobs,
    enqueueInTransaction: (_tx, queue, payload) => {
      jobs.push({ queue: queue.name, payload });
      return Promise.resolve(randomUUID());
    },
  };
}

export type ToolReply = z.infer<typeof CallToolResultSchema>;

export interface McpClient {
  readonly client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<ToolReply>;
  readResource(uri: string): Promise<{ readonly uri: string; readonly mimeType?: string; readonly text: string }>;
  close(): Promise<void>;
}

export async function connectClient(mcpUrl: string, token: string, headers: Record<string, string> = {}): Promise<McpClient> {
  const client = new Client({ name: 'test-of-integration', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}`, ...headers } } }));
  await client.listTools();
  return {
    client,
    call: async (name, args) => assertTextEqualsStructured(CallToolResultSchema.parse(await client.callTool({ name, ...(args === undefined ? {} : { arguments: args }) }))),
    readResource: async (uri) => {
      const { contents } = await client.readResource({ uri });
      const text = z.object({ uri: z.string(), mimeType: z.string().optional(), text: z.string() }).parse(contents[0]);
      return { uri: text.uri, ...(text.mimeType === undefined ? {} : { mimeType: text.mimeType }), text: text.text };
    },
    close: () => client.close(),
  };
}

export function structured<Schema extends z.ZodType>(reply: ToolReply, schema: Schema): z.output<Schema> {
  if (reply.isError === true) throw new Error(`the tool failed: ${JSON.stringify(reply.structuredContent)}`);
  return schema.parse(reply.structuredContent);
}

export function errorOf(reply: ToolReply) {
  if (reply.isError !== true) throw new Error('the tool should have failed');
  return ErrorResponse.parse(reply.structuredContent).error;
}

const TextBlock = z.object({ type: z.literal('text'), text: z.string() });

export function jsonOf(reply: Pick<ToolReply, 'structuredContent'>): string {
  return JSON.stringify(reply.structuredContent);
}

export function assertTextEqualsStructured<Reply extends { readonly content: readonly unknown[]; readonly structuredContent?: Record<string, unknown> | undefined }>(reply: Reply): Reply {
  if (reply.content.length !== 1) throw new Error(`the result must have exactly one content block, it has ${String(reply.content.length)}`);
  const block = TextBlock.safeParse(reply.content[0]);
  if (!block.success) throw new Error('the only content block must be a text block');
  if (reply.structuredContent === undefined) throw new Error('the result has no structuredContent');
  if (block.data.text !== JSON.stringify(reply.structuredContent)) throw new Error('the text of the result is not the JSON of structuredContent');
  return reply;
}

export interface RawReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

export function rawPost(port: number, options: { host?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(options.body ?? { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: options.host ?? `127.0.0.1:${String(port)}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': Buffer.byteLength(payload),
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}
