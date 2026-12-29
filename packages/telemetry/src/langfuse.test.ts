import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { ExportResultCode } from '@opentelemetry/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';
import { GEN_AI_ATTRIBUTES, GEN_AI_CONTENT_ATTRIBUTES } from './gen-ai.ts';
import { GenAiSpanExporter, langfuseHeaders, langfuseTracesUrl } from './langfuse.ts';
import { RecordingSpanExporter } from './recording-exporters.ts';
import { SPAN_NAMES } from './span-names.ts';
import { startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';
import { withSpan } from './with-span.ts';

const PUBLIC_KEY = 'pk-lf-random-7f3a91';
const SECRET_KEY = 'sk-lf-random-c20b84';
const CONTENT = "Meeting about Maria's dismissal";
const base = { workspace_id: 'ws-1', session_id: 'none', feature: 'ai' };
const OTLP_UNUSED = 'http://127.0.0.1:4318';

const handles: TelemetryHandle[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.shutdown();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
          server.closeAllConnections();
        }),
    ),
  );
});

function begin(options: Parameters<typeof startTelemetry>[0]): TelemetryHandle {
  const handle = startTelemetry(options);
  handles.push(handle);
  return handle;
}

interface Received {
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

function portOf(server: Server | ReturnType<typeof createTcpServer>): number {
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server without a port');
  return address.port;
}

async function fakeLangfuse(received: Received[], hang = false): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({ path: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') });
      if (hang) return;
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String(portOf(server))}`;
}

async function refusedEndpoint(): Promise<string> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = portOf(server);
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return `http://127.0.0.1:${String(port)}`;
}

function modelCall(model: string): Promise<void> {
  const attributes = {
    ...base,
    [GEN_AI_ATTRIBUTES.operationName]: 'chat',
    [GEN_AI_ATTRIBUTES.providerName]: 'fake',
    [GEN_AI_ATTRIBUTES.requestModel]: model,
  };
  return withSpan(SPAN_NAMES.aiGenerate, attributes, (span) => {
    span.setAttribute(GEN_AI_CONTENT_ATTRIBUTES.inputMessages, CONTENT);
    span.setAttribute(GEN_AI_CONTENT_ATTRIBUTES.outputMessages, CONTENT);
    span.setAttribute('ai.prompt', CONTENT);
    return Promise.resolve();
  });
}

function spanNamesIn(body: string): string[] {
  const Payload = z.object({
    resourceSpans: z.array(z.object({ scopeSpans: z.array(z.object({ spans: z.array(z.object({ name: z.string() })) })) })),
  });
  return Payload.parse(JSON.parse(body)).resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans.map((span) => span.name)));
}

describe('Langfuse', () => {
  it('[telemetry:langfuse-only-gen-ai] only model call spans reach Langfuse, and only with metadata', async () => {
    const received: Received[] = [];
    const baseUrl = await fakeLangfuse(received);
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: await refusedEndpoint(),
      enabled: true,
      scheduledDelayMillis: 10,
      langfuse: { baseUrl, publicKey: PUBLIC_KEY, secretKey: SECRET_KEY },
    });

    await modelCall('model-x');
    await withSpan(SPAN_NAMES.taskRead, { ...base, feature: 'tasks' }, async () => (await fetch(`${baseUrl}/another-thing`)).status);
    await withSpan(SPAN_NAMES.mcpToolCall, { ...base, feature: 'mcp' }, () => Promise.resolve());
    await handle.shutdown();

    const traces = received.filter((request) => request.path === '/api/public/otel/v1/traces');
    expect(traces.length).toBeGreaterThan(0);
    expect(traces.flatMap((request) => spanNamesIn(request.body))).toEqual(['ai.generate']);
    const body = traces.map((request) => request.body).join('\n');
    expect(body).toContain('gen_ai.request.model');
    expect(body).toContain('model-x');
    expect(body).not.toContain(CONTENT);
    expect(body).not.toContain('gen_ai.input.messages');
    expect(body).not.toContain('gen_ai.output.messages');
    expect(body).not.toContain('ai.prompt');
    for (const request of traces) {
      expect(request.headers.authorization).toBe(`Basic ${Buffer.from(`${PUBLIC_KEY}:${SECRET_KEY}`).toString('base64')}`);
      expect(request.headers['x-langfuse-ingestion-version']).toBe('4');
    }
  });

  it('[telemetry:langfuse-only-gen-ai] the filter passes only the span with gen_ai.operation.name and answers success when none is left', async () => {
    const inner = new RecordingSpanExporter();
    const handle = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: OTLP_UNUSED,
      enabled: true,
      spanExporter: new GenAiSpanExporter(inner),
      scheduledDelayMillis: 60_000,
    });
    await withSpan(SPAN_NAMES.taskRead, { ...base, feature: 'tasks' }, () => Promise.resolve());
    await modelCall('model-x');
    await handle.shutdown();

    expect(inner.spans.map((span) => span.name)).toEqual(['ai.generate']);
    const results: number[] = [];
    new GenAiSpanExporter(inner).export([], (result) => results.push(result.code));
    expect(results).toEqual([ExportResultCode.SUCCESS]);
    await expect(new GenAiSpanExporter(inner).forceFlush()).resolves.toBeUndefined();
  });

  it('[telemetry:langfuse-only-with-keys] without both keys there is no second exporter, and a single key is an option error without the value', async () => {
    const received: Received[] = [];
    const baseUrl = await fakeLangfuse(received);

    const off = begin({
      serviceName: 'test',
      environment: 'test',
      otlpEndpoint: await refusedEndpoint(),
      enabled: true,
      scheduledDelayMillis: 10,
      langfuse: { baseUrl },
    });
    await modelCall('model-x');
    await off.shutdown();
    expect(received).toEqual([]);

    const attempt = (langfuse: { publicKey?: string; secretKey?: string }) => () => {
      startTelemetry({ serviceName: 'test', environment: 'test', otlpEndpoint: OTLP_UNUSED, enabled: true, langfuse: { baseUrl, ...langfuse } });
    };
    for (const langfuse of [{ publicKey: PUBLIC_KEY }, { secretKey: SECRET_KEY }]) {
      expect(attempt(langfuse)).toThrow(ZodError);
      expect(attempt(langfuse)).toThrow(/langfuse/);
      expect(attempt(langfuse)).not.toThrow(new RegExp(`${PUBLIC_KEY}|${SECRET_KEY}`));
    }
  });

  it('[telemetry:langfuse-only-with-keys] a base URL with a trailing slash does not double the slash, and authentication is Basic with both keys', () => {
    expect(langfuseTracesUrl('https://cloud.langfuse.com///')).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces');
    expect(langfuseHeaders({ baseUrl: 'https://x.test', publicKey: 'a', secretKey: 'b' })).toEqual({
      Authorization: 'Basic YTpi',
      'x-langfuse-ingestion-version': '4',
    });
  });

  it('[telemetry:langfuse-down] with Langfuse refusing or not answering, the app does not wait, the queue has a limit and shutdown finishes on time', async () => {
    for (const hang of [false, true]) {
      const received: Received[] = [];
      const baseUrl = hang ? await fakeLangfuse(received, true) : await refusedEndpoint();
      const handle = begin({
        serviceName: 'test',
        environment: 'test',
        otlpEndpoint: await refusedEndpoint(),
        enabled: true,
        langfuse: { baseUrl, publicKey: PUBLIC_KEY, secretKey: SECRET_KEY },
        scheduledDelayMillis: 10,
        exportTimeoutMillis: 300,
        shutdownTimeoutMillis: 1000,
        maxQueueSize: 8,
        maxExportBatchSize: 4,
      });

      const started = performance.now();
      for (let index = 0; index < 200; index += 1) await modelCall(`model-${String(index)}`);
      const callsElapsed = performance.now() - started;
      const shutdownStarted = performance.now();
      await handle.shutdown();
      const shutdownElapsed = performance.now() - shutdownStarted;

      expect(callsElapsed).toBeLessThan(10_000);
      expect(shutdownElapsed).toBeLessThan(2500);
      if (hang) {
        expect(received.flatMap((request) => spanNamesIn(request.body)).length).toBeLessThan(100);
      }
    }
  });
});
