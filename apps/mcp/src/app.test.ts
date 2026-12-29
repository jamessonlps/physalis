import { ErrorResponse, TraceId } from '@physalis/contracts';
import { trace } from '@opentelemetry/api';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, createFakeCore, EMPTY_SEARCH, MCP_OAUTH_RESOURCE, MCP_OAUTH_TOKEN_TEXT, MCP_TOKEN_TEXT, OTHER_TOKEN_ID, OTHER_TOKEN_TEXT, authOf } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, MCP_HEADERS, MCP_URL, post, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';
import { createMcpApp } from './app.ts';
import { MCP_BODY_LIMIT_BYTES, type McpEnv } from './deps.ts';

const LIST_TOOLS = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

async function errorBodyOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[mcp:oauth-access-token] /mcp with an OAuth access token', () => {
  it('[mcp:oauth-access-token] a psa_ token goes to the core with the resource the request reached and opens /mcp as the same connection', async () => {
    const calls: { token: string; resource: string; now: Date }[] = [];
    const personal: string[] = [];
    const { app } = createTestMcp({
      core: {
        authenticateMcpToken: (token) => {
          personal.push(token);
          return Promise.resolve(null);
        },
        authenticateOauthAccessToken: (token, resource, now) => {
          calls.push({ token, resource, now });
          return Promise.resolve(AUTH);
        },
      },
    });

    const response = await post(app, LIST_TOOLS, { Authorization: `Bearer ${MCP_OAUTH_TOKEN_TEXT}` });

    expect(response.status).toBe(200);
    expect(calls).toEqual([{ token: MCP_OAUTH_TOKEN_TEXT, resource: MCP_OAUTH_RESOURCE, now: T0 }]);
    expect(personal).toEqual([]);
  });

  it('[mcp:oauth-access-token] the resource follows the address the client used: localhost is asked as localhost (the core makes the loopback names the same)', async () => {
    const resources: string[] = [];
    const { app } = createTestMcp({
      core: {
        authenticateOauthAccessToken: (_token, resource) => {
          resources.push(resource);
          return Promise.resolve(null);
        },
      },
    });

    const response = await Promise.resolve(
      app.request('http://localhost:8080/mcp', { method: 'POST', headers: { ...MCP_HEADERS, Authorization: `Bearer ${MCP_OAUTH_TOKEN_TEXT}` }, body: JSON.stringify(LIST_TOOLS) }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe(
      'Bearer realm="physalis-mcp", resource_metadata="http://localhost:8080/.well-known/oauth-protected-resource/mcp", error="invalid_token"',
    );
    expect(resources).toEqual(['http://localhost:8080/mcp']);
  });

  it('[mcp:oauth-access-token] a refresh token or a psa_ of the wrong length never reaches the core', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({
      core: {
        authenticateOauthAccessToken: (token) => {
          asked.push(token);
          return Promise.resolve(AUTH);
        },
      },
    });
    for (const token of [`psr_${'o'.repeat(43)}`, `psa_${'o'.repeat(42)}`]) {
      const response = await post(app, LIST_TOOLS, { Authorization: `Bearer ${token}` });
      expect(response.status).toBe(401);
    }
    expect(asked).toEqual([]);
  });
});

describe('MCP token authentication', () => {
  it('without Authorization: 401 with WWW-Authenticate, in the single error format and with the trace_id in the body and in the header', async () => {
    const { app } = createTestMcp();
    const response = await Promise.resolve(app.request(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));

    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="physalis-mcp", resource_metadata="http://127.0.0.1:3001/.well-known/oauth-protected-resource/mcp"');
    const error = await errorBodyOf(response);
    expect(error.code).toBe('unauthenticated');
    expect(error.traceId).toBe(response.headers.get('X-Trace-Id'));
    expect(TraceId.safeParse(error.traceId).success).toBe(true);
  });

  it('Authorization with another scheme is not a token', async () => {
    const { app } = createTestMcp();
    const response = await post(app, LIST_TOOLS, { Authorization: 'Basic dXN1YXJpbzpzZW5oYQ==' });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="physalis-mcp", resource_metadata="http://127.0.0.1:3001/.well-known/oauth-protected-resource/mcp"');
  });

  it('text that does not have the shape of an MCP token (like the user session token) gives 401 invalid_token without reaching the core', async () => {
    const asked: string[] = [];
    const { app } = createTestMcp({
      core: { authenticateMcpToken: (token) => {
        asked.push(token);
        return Promise.resolve(null);
      } },
    });
    for (const token of ['T'.repeat(43), `psp_${'k'.repeat(42)}`, 'psp_short', `xpsp_${'k'.repeat(43)}`]) {
      const response = await post(app, LIST_TOOLS, { Authorization: `Bearer ${token}` });
      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="physalis-mcp", resource_metadata="http://127.0.0.1:3001/.well-known/oauth-protected-resource/mcp", error="invalid_token"');
    }
    expect(asked).toEqual([]);
  });

  it('the session cookie does not open /mcp', async () => {
    const { app } = createTestMcp();
    const response = await post(app, LIST_TOOLS, { Authorization: '', Cookie: `physalis_session=${'T'.repeat(43)}` });
    expect(response.status).toBe(401);
  });

  it('a token with the right shape that the core does not know (revoked, expired or nonexistent) gives 401 invalid_token', async () => {
    const { app } = createTestMcp();
    const response = await post(app, LIST_TOOLS, { Authorization: `Bearer psp_${'z'.repeat(43)}` });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('invalid_token');
    expect((await errorBodyOf(response)).message).not.toContain('zzzz');
  });

  it('the core receives the token text and the time from the injected clock; a valid token opens /mcp', async () => {
    const calls: { token: string; now: Date }[] = [];
    const { app } = createTestMcp({
      core: {
        authenticateMcpToken: (token, now) => {
          calls.push({ token, now });
          return Promise.resolve(AUTH);
        },
      },
    });
    const response = await post(app, LIST_TOOLS);
    expect(response.status).toBe(200);
    expect(calls).toEqual([{ token: MCP_TOKEN_TEXT, now: T0 }]);
  });

  it('a core error while authenticating becomes 500 in the single format, and the log carries only the error type', async () => {
    const { app, logs } = createTestMcp({
      core: { authenticateMcpToken: () => Promise.reject(new Error(`failure with ${MCP_TOKEN_TEXT}`)) },
    });
    const response = await post(app, LIST_TOOLS);

    expect(response.status).toBe(500);
    const error = await errorBodyOf(response);
    expect(error).toMatchObject({ code: 'internal', traceId: response.headers.get('X-Trace-Id') });
    expect(logs.text()).toContain('"error_type":"Error"');
    expect(logs.text()).not.toContain(MCP_TOKEN_TEXT);
    expect(JSON.stringify(error)).not.toContain(MCP_TOKEN_TEXT);
  });
});

describe('Host and Origin', () => {
  it('Host outside 127.0.0.1 and localhost: 403, even with a valid token', async () => {
    const { app } = createTestMcp();
    for (const url of ['http://evil.example/mcp', 'http://evil.example:3001/mcp', 'http://127.0.0.1.evil.example/mcp', 'http://[::1]:3001/mcp']) {
      const response = await post(app, LIST_TOOLS, {}, url);
      expect(response.status).toBe(403);
      expect((await errorBodyOf(response)).message).toBe('Host not allowed.');
    }
  });

  it('127.0.0.1 and localhost, with or without a port, pass', async () => {
    const { app } = createTestMcp();
    for (const url of ['http://127.0.0.1:3001/mcp', 'http://localhost:3001/mcp', 'http://localhost/mcp']) {
      expect((await post(app, LIST_TOOLS, {}, url)).status).toBe(200);
    }
  });

  it('[mcp:origin-refused] with MCP_ALLOWED_ORIGINS empty, any Origin gives 403 (even with a valid token and even the interface origin), and no Origin passes', async () => {
    const { app } = createTestMcp({ deps: { allowedOrigins: [] } });
    for (const origin of ['https://evil.example', 'http://localhost:5173', 'http://127.0.0.1:8080', 'http://localhost:8080', 'null', '']) {
      const response = await post(app, LIST_TOOLS, { Origin: origin });
      expect(response.status).toBe(403);
      expect((await errorBodyOf(response)).message).toBe('Origin not allowed.');
    }
    expect((await post(app, LIST_TOOLS)).status).toBe(200);
  });

  it('[mcp:origin-refused] the harness default is the empty list, like the variable default', async () => {
    const { app, deps } = createTestMcp();
    expect(deps.allowedOrigins).toEqual([]);
    expect((await post(app, LIST_TOOLS, { Origin: 'http://localhost:5173' })).status).toBe(403);
  });

  it('Origin outside MCP_ALLOWED_ORIGINS: 403, even with a valid token', async () => {
    const { app } = createTestMcp({ deps: { allowedOrigins: ['http://localhost:5173'] } });
    const response = await post(app, LIST_TOOLS, { Origin: 'https://evil.example' });
    expect(response.status).toBe(403);
    expect((await errorBodyOf(response)).message).toBe('Origin not allowed.');
  });

  it('an Origin listed in MCP_ALLOWED_ORIGINS passes, and so does a client without an Origin (CLI)', async () => {
    const { app } = createTestMcp({ deps: { allowedOrigins: ['http://localhost:5173'] } });
    expect((await post(app, LIST_TOOLS, { Origin: 'http://localhost:5173' })).status).toBe(200);
    expect((await post(app, LIST_TOOLS)).status).toBe(200);
  });

  it('Host and Origin are checked before the token: without a token and with a strange Origin, the error is 403', async () => {
    const { app } = createTestMcp();
    const response = await post(app, LIST_TOOLS, { Authorization: '', Origin: 'https://evil.example' });
    expect(response.status).toBe(403);
  });
});

describe('only POST speaks MCP', () => {
  it.each(['GET', 'DELETE', 'PUT'])('%s with a valid token: 405 with Allow: POST', async (method) => {
    const { app } = createTestMcp();
    const response = await Promise.resolve(app.request(MCP_URL, { method, headers: MCP_HEADERS }));
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('GET without a token is still 401: the method is only judged after authentication', async () => {
    const { app } = createTestMcp();
    const response = await Promise.resolve(app.request(MCP_URL, { method: 'GET' }));
    expect(response.status).toBe(401);
  });

  it('the transport refuses a body that is not JSON with a protocol error, and a body over 1 MB', async () => {
    const { app } = createTestMcp();
    const malformed = await Promise.resolve(app.request(MCP_URL, { method: 'POST', headers: MCP_HEADERS, body: '{not json' }));
    expect(malformed.status).toBe(400);
    const large = await Promise.resolve(
      app.request(MCP_URL, { method: 'POST', headers: MCP_HEADERS, body: JSON.stringify({ ...LIST_TOOLS, padding: 'x'.repeat(MCP_BODY_LIMIT_BYTES) }) }),
    );
    expect(large.status).toBe(413);
  });
});

describe('[mcp:limit-by-token] request limit per token', () => {
  it('[mcp:limit-by-token] above the per-minute limit: 429 with Retry-After, and below it nothing changes', async () => {
    const { app, clock } = createTestMcp({ deps: { rateLimitPerMinute: 3 } });
    for (let call = 0; call < 3; call += 1) expect((await post(app, LIST_TOOLS)).status).toBe(200);

    clock.set(new Date(T0.getTime() + 20_000));
    const blocked = await post(app, LIST_TOOLS);

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('40');
    const error = await errorBodyOf(blocked);
    expect(error.code).toBe('rate_limited');
    expect(error.traceId).toBe(blocked.headers.get('X-Trace-Id'));
  });

  it('[mcp:limit-by-token] the window reopens one minute after the first request', async () => {
    const { app, clock } = createTestMcp({ deps: { rateLimitPerMinute: 1 } });
    expect((await post(app, LIST_TOOLS)).status).toBe(200);
    expect((await post(app, LIST_TOOLS)).status).toBe(429);

    clock.set(new Date(T0.getTime() + 59_999));
    expect((await post(app, LIST_TOOLS)).status).toBe(429);
    clock.set(new Date(T0.getTime() + 60_000));
    expect((await post(app, LIST_TOOLS)).status).toBe(200);
  });

  it('[mcp:limit-by-token] each token has its own window, and the text of an invalid token spends no one else window', async () => {
    const { app } = createTestMcp({
      deps: { rateLimitPerMinute: 1 },
      core: createFakeCore({
        authenticateMcpToken: (token) => Promise.resolve(token === MCP_TOKEN_TEXT ? AUTH : token === OTHER_TOKEN_TEXT ? authOf(OTHER_TOKEN_ID) : null),
      }),
    });
    expect((await post(app, LIST_TOOLS)).status).toBe(200);
    expect((await post(app, LIST_TOOLS)).status).toBe(429);
    expect((await post(app, LIST_TOOLS, { Authorization: `Bearer ${OTHER_TOKEN_TEXT}` })).status).toBe(200);
    expect((await post(app, LIST_TOOLS, { Authorization: `Bearer psp_${'z'.repeat(43)}` })).status).toBe(401);
    expect((await post(app, LIST_TOOLS, { Authorization: `Bearer ${OTHER_TOKEN_TEXT}` })).status).toBe(429);
  });
});

describe('request trace', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  const TRACE = '0af7651916cd43dd8448eb211c80319c';
  const PARENT_SPAN = 'b7ad6b7169203331';
  const TRACEPARENT = `00-${TRACE}-${PARENT_SPAN}-01`;

  it('[mcp:trace-id-in-response] with no trace in progress and no traceparent, the request gets a new trace_id, the same in the header and in the error', async () => {
    const { app } = createTestMcp();
    const first = await post(app, LIST_TOOLS, { Authorization: '' });
    const second = await post(app, LIST_TOOLS, { Authorization: '' });

    const firstId = (await errorBodyOf(first)).traceId;
    expect(first.headers.get('X-Trace-Id')).toBe(firstId);
    expect(TraceId.safeParse(firstId).success).toBe(true);
    expect(firstId).not.toBe((await errorBodyOf(second)).traceId);
  });

  it('[mcp:traceparent] the POST traceparent continues the trace: the response trace_id is its own', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: { search: () => Promise.resolve(EMPTY_SEARCH) } });

    const result = await callTool(app, 'search', { q: 'script' }, { traceparent: TRACEPARENT });

    expect(result.structuredContent?.['trace_id']).toBe(TRACE);
    const [toolSpan] = tracing.spansNamed('mcp_tool.call');
    expect(toolSpan?.spanContext().traceId).toBe(TRACE);
    expect(toolSpan?.parentSpanContext?.spanId).toBe(PARENT_SPAN);
  });

  it('[mcp:traceparent] a trace already in progress (the API HTTP span) wins over the header traceparent', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: { search: () => Promise.resolve(EMPTY_SEARCH) } });
    const tracer = trace.getTracer('test');

    const outcome = await tracer.startActiveSpan('http.server', async (span) => {
      const result = await callTool(app, 'search', { q: 'script' }, { traceparent: TRACEPARENT });
      span.end();
      return { result, httpTrace: span.spanContext().traceId, httpSpan: span.spanContext().spanId };
    });

    expect(outcome.httpTrace).not.toBe(TRACE);
    expect(outcome.result.structuredContent?.['trace_id']).toBe(outcome.httpTrace);
    const [toolSpan] = tracing.spansNamed('mcp_tool.call');
    expect(toolSpan?.parentSpanContext?.spanId).toBe(outcome.httpSpan);
  });

  it('an invalid traceparent is ignored, and the trace_id the API already gave the request wins', async () => {
    const upstream = 'c'.repeat(32);
    const mcp = createTestMcp();
    const host = new Hono<McpEnv>();
    host.use('*', async (c, next) => {
      c.set('traceId', upstream);
      await next();
    });
    host.route('/', createMcpApp(mcp.deps));

    const response = await Promise.resolve(
      host.request(MCP_URL, { method: 'POST', headers: { ...MCP_HEADERS, Authorization: '', traceparent: 'garbage' }, body: '{}' }),
    );

    expect((await errorBodyOf(response)).traceId).toBe(upstream);
    expect(response.headers.get('X-Trace-Id')).toBe(upstream);
  });

  it('the active context inside the handler is the request one', async () => {
    tracing = installTracing();
    const seen: string[] = [];
    const { app } = createTestMcp({
      core: {
        search: () => {
          const active = trace.getActiveSpan()?.spanContext().traceId;
          if (active !== undefined) seen.push(active);
          return Promise.resolve(EMPTY_SEARCH);
        },
      },
    });
    await callTool(app, 'search', { q: 'script' }, { traceparent: TRACEPARENT });
    expect(seen).toEqual([TRACE]);
  });
});
