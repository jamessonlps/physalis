import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTestApp, DOWNLOAD_TICKET, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { routeModel } from './http-route.ts';

const API_DIR = resolve(import.meta.dirname, '../../..');
const run = promisify(execFile);

const AttributeValue = z.object({ stringValue: z.string().optional(), intValue: z.union([z.string(), z.number()]).optional() });
const Export = z.object({
  resourceMetrics: z.array(
    z.object({
      scopeMetrics: z.array(
        z.object({
          metrics: z.array(
            z.object({
              name: z.string(),
              histogram: z.object({ dataPoints: z.array(z.object({ attributes: z.array(z.object({ key: z.string(), value: AttributeValue })).default([]) })) }).optional(),
            }),
          ),
        }),
      ),
    }),
  ),
});

type Series = Record<string, string>;

async function serverSeries(): Promise<{ series: Series[]; raw: string }> {
  const bodies: string[] = [];
  const collector = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.url === '/v1/metrics') bodies.push(Buffer.concat(chunks).toString('utf8'));
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    });
  });
  await new Promise<void>((done) => collector.listen(0, '127.0.0.1', done));
  const address = collector.address();
  if (address === null || typeof address === 'string') throw new Error('collector without a port');
  try {
    await run(process.execPath, ['--import', './scripts/register-instrumentation.ts', './test-kit/metrics-child.ts'], {
      cwd: API_DIR,
      env: { ...process.env, CHILD_OTLP_ENDPOINT: `http://127.0.0.1:${String(address.port)}` },
      timeout: 60_000,
    });
  } finally {
    collector.closeAllConnections();
    collector.close();
  }
  const series: Series[] = [];
  for (const body of bodies) {
    for (const resource of Export.parse(JSON.parse(body)).resourceMetrics) {
      for (const scope of resource.scopeMetrics) {
        for (const metric of scope.metrics.filter((candidate) => candidate.name === 'http.server.request.duration')) {
          for (const point of metric.histogram?.dataPoints ?? []) {
            series.push(Object.fromEntries(point.attributes.map(({ key, value }) => [key, String(value.stringValue ?? value.intValue)])));
          }
        }
      }
    }
  }
  return { series, raw: bodies.join('\n') };
}

describe('http.route of the metrics and the spans', () => {
  let result: Awaited<ReturnType<typeof serverSeries>>;
  beforeAll(async () => {
    result = await serverSeries();
  }, 60_000);

  it('[api:metric-http-route] the http.server.request.duration of a real request carries the route as a template, the method and the status, and never the path', () => {
    const { series, raw } = result;

    const live = series.find((point) => point['http.route'] === '/health/live');
    expect(live).toMatchObject({ 'http.request.method': 'GET', 'http.response.status_code': '200' });
    const tasks = series.find((point) => point['http.route'] === '/workspaces/{workspaceId}/tasks/{task}');
    expect(tasks).toMatchObject({ 'http.request.method': 'GET', 'http.response.status_code': '200' });
    expect(raw).not.toContain(WORKSPACE_ID);
    expect(raw).not.toContain(TASK.id);
    expect(raw).not.toContain('secret-in-query');
    expect(raw).not.toContain('/not/exists');
  });

  it('[api:metric-http-route] the single-use MCP download has no http.route at all, like the rest of the mounted MCP app, and the ticket (a secret) never comes out in a label', () => {
    const { series, raw } = result;

    const download = series.find((point) => point['http.response.status_code'] === '401');
    expect(download).toMatchObject({ 'http.request.method': 'GET' });
    expect(download).not.toHaveProperty('http.route');
    expect(raw).not.toContain(DOWNLOAD_TICKET);
    expect(raw).not.toContain('/mcp/downloads');
    expect(series.flatMap((point) => Object.values(point)).some((value) => value.includes(DOWNLOAD_TICKET))).toBe(false);
    expect(routeModel('/mcp/downloads/:ticket')).toBe('/mcp/downloads/{ticket}');
  });

  it('[api:metric-http-route] the route that does not exist has no http.route', () => {
    const { series } = result;

    const missing = series.find((point) => point['http.response.status_code'] === '404');
    expect(missing).toBeDefined();
    expect(missing).not.toHaveProperty('http.route');
  });

  it('[api:metric-http-route] the middleware runs on the in-process request: the route that matched and the one that did not both pass without error and with the usual response', async () => {
    const { app } = createTestApp();

    expect((await app.request('/health/live')).status).toBe(200);
    expect((await app.request('/not/exists')).status).toBe(404);
  });

  it('[api:metric-http-route] routeModel turns the Hono path into the OpenAPI style and ignores the middlewares\' wildcard', () => {
    expect(routeModel('/workspaces/:workspaceId/tasks/:taskId')).toBe('/workspaces/{workspaceId}/tasks/{taskId}');
    expect(routeModel('/files/:id{[0-9]+}')).toBe('/files/{id}');
    expect(routeModel('/health/live')).toBe('/health/live');
    expect(routeModel('/*')).toBeUndefined();
    expect(routeModel('*')).toBeUndefined();
  });
});
