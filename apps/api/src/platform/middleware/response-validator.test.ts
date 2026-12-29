import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { ErrorResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../deps.ts';
import { responseValidator } from './response-validator.ts';
import { traceMiddleware } from './trace.ts';
import { BEARER, WORKSPACE_ID, brokenTask, createTestApp, memoryLogger, steppingClock, TEST_AI, TEST_CONFIG, createFakeCore } from '../../../test-kit/fake-core.ts';

const TASK_URL = `/workspaces/${WORKSPACE_ID}/tasks/TASK-1`;

describe('response check against the route\'s schema', () => {
  it('a core response outside the contract becomes a generic 500, with the field paths logged and without the data', async () => {
    const { app, logs } = createTestApp({
      core: { getTask: () => Promise.resolve(brokenTask({ title: 42, priority: 'very-urgent-confidential' })) },
    });

    const response = await app.request(TASK_URL, { headers: BEARER });

    expect(response.status).toBe(500);
    const text = await response.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error).toMatchObject({ code: 'internal', message: 'Unexpected error. Try again.' });
    expect(text).not.toContain('confidential');
    const entry = logs.parsed().find((line) => JSON.stringify(line).includes('response outside the contract'));
    expect(entry).toMatchObject({ route: '/workspaces/:workspaceId/tasks/:task', status: 200 });
    expect(JSON.stringify(entry)).toContain('title: invalid_type');
    expect(JSON.stringify(entry)).toContain('priority: invalid_value');
    expect(logs.text()).not.toContain('confidential');
  });

  it('with the check turned off (production), the core\'s response goes out as it came', async () => {
    const { app } = createTestApp({
      core: { getTask: () => Promise.resolve(brokenTask({ title: 42 })) },
      config: { validateResponses: false },
    });

    const response = await app.request(TASK_URL, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ title: 42 });
  });

  describe('test routes with varied contracts', () => {
    const logs = memoryLogger();
    const deps = { core: createFakeCore(), ai: TEST_AI, clock: steppingClock(), config: TEST_CONFIG, logger: logs.logger };
    const app = new OpenAPIHono<AppEnv>();
    app.use('*', traceMiddleware(deps));
    app.use('*', responseValidator(app, deps));
    app.use('/swapped', async (c, next) => {
      await next();
      c.res = c.body(null, 418);
    });
    app.openapi(
      createRoute({ method: 'get', path: '/json', responses: { 200: { description: 'ok', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } } } }),
      (c) => c.json({ ok: true as const }, 200),
    );
    app.openapi(createRoute({ method: 'get', path: '/swapped', responses: { 200: { description: 'ok' } } }), (c) => c.body(null, 200));
    app.openapi(
      createRoute({ method: 'get', path: '/text', responses: { 200: { description: 'ok', content: { 'text/plain': { schema: z.string() } } } } }),
      (c) => c.text('oi', 200),
    );
    app.openapi(
      createRoute({
        method: 'get',
        path: '/schema-free',
        responses: {
          200: { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } },
          204: { description: 'no body' },
        },
      }),
      () => Response.json({ anyValue: 'thing' }),
    );
    app.get('/out-of-contract', (c) => c.json({ anyValue: 'thing' }, 202));

    it('a response that meets the declared schema passes', async () => {
      expect((await app.request('/json')).status).toBe(200);
    });

    it('a status the route does not declare becomes a 500, with the log saying which route and which status', async () => {
      const response = await app.request('/swapped');

      expect(response.status).toBe(500);
      expect(logs.parsed()).toContainEqual(
        expect.objectContaining({ msg: 'response outside the contract', route: '/swapped', status: 418, problems: ['status not declared'] }),
      );
    });

    it('content that is not JSON, or a schema that is not Zod, is not checked', async () => {
      expect((await app.request('/text')).status).toBe(200);
      expect((await app.request('/schema-free')).status).toBe(200);
    });

    it('a route that is not in the contract is not checked', async () => {
      expect((await app.request('/out-of-contract')).status).toBe(202);
    });
  });
});
