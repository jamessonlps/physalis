import { ErrorResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { EnvError, readEnv } from './env.ts';
import { ORIGIN, TEST_CONFIG, TOKEN, createTestApp } from '../../test-kit/fake-core.ts';

const DATABASE_URL = 'postgres://physalis:database-secret@127.0.0.1:5432/physalis';
const LIST_TOOLS = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

function postMcp(app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string>) {
  return Promise.resolve(
    app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(LIST_TOOLS),
    }),
  );
}

describe('[api:mcp-separate-origins] MCP_ALLOWED_ORIGINS in the environment', () => {
  it('[api:mcp-separate-origins] without the variable, the MCP list is empty, even with ALLOWED_ORIGINS filled in', () => {
    const env = readEnv({ DATABASE_URL, ALLOWED_ORIGINS: 'http://127.0.0.1:8080,http://localhost:8080' });

    expect(env.config.allowedOrigins).toEqual(['http://127.0.0.1:8080', 'http://localhost:8080']);
    expect(env.config.mcp.allowedOrigins).toEqual([]);
  });

  it('[api:mcp-separate-origins] empty, or with only spaces and commas, it stays empty', () => {
    expect(readEnv({ DATABASE_URL, MCP_ALLOWED_ORIGINS: '' }).config.mcp.allowedOrigins).toEqual([]);
    expect(readEnv({ DATABASE_URL, MCP_ALLOWED_ORIGINS: ' , ,' }).config.mcp.allowedOrigins).toEqual([]);
  });

  it('[api:mcp-separate-origins] reads the comma-separated list and keeps only the origin (no slash or path)', () => {
    const env = readEnv({ DATABASE_URL, MCP_ALLOWED_ORIGINS: ' https://client.example.test/ , http://localhost:6274/path' });

    expect(env.config.mcp.allowedOrigins).toEqual(['https://client.example.test', 'http://localhost:6274']);
    expect(env.config.allowedOrigins).toEqual(['http://localhost:5173']);
  });

  it.each(['localhost:6274', 'ftp://client.example.test', 'https://ok.example.test,not-a-url'])(
    '[api:mcp-separate-origins] MCP_ALLOWED_ORIGINS=%s is refused, naming the variable and without showing values',
    (value) => {
      const attempt = () => readEnv({ DATABASE_URL, MCP_ALLOWED_ORIGINS: value });

      expect(attempt).toThrow(EnvError);
      expect(attempt).toThrow('MCP_ALLOWED_ORIGINS');
      expect(attempt).not.toThrow(/database-secret/);
    },
  );
});

describe('[api:mcp-separate-origins] the API\'s ALLOWED_ORIGINS does not open /mcp', () => {
  it('[api:mcp-separate-origins] the interface\'s origin, which the API accepts, gets 403 on /mcp when MCP_ALLOWED_ORIGINS is empty', async () => {
    const { app } = createTestApp({ core: { authenticateMcpToken: () => Promise.resolve(null), logout: () => Promise.resolve() } });
    expect(TEST_CONFIG.allowedOrigins).toEqual([ORIGIN]);

    const onApi = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN } });
    const onMcp = await postMcp(app, { Origin: ORIGIN, Authorization: 'Bearer psp_unknown' });

    expect(onApi.status).toBe(204);
    expect(onMcp.status).toBe(403);
    expect(ErrorResponse.parse(await onMcp.json()).error.message).toBe('Origin not allowed.');
  });

  it('[api:mcp-separate-origins] without Origin, /mcp goes on to the token (401 with an unknown token)', async () => {
    const { app } = createTestApp({ core: { authenticateMcpToken: () => Promise.resolve(null) } });

    expect((await postMcp(app, { Authorization: 'Bearer psp_unknown' })).status).toBe(401);
  });

  it('[api:mcp-separate-origins] the origin listed only in MCP_ALLOWED_ORIGINS passes the /mcp guard, and the API keeps refusing it', async () => {
    const mcpOnly = 'https://client.example.test';
    const { app } = createTestApp({
      core: { authenticateMcpToken: () => Promise.resolve(null), logout: () => Promise.resolve() },
      config: { mcp: { ...TEST_CONFIG.mcp, allowedOrigins: [mcpOnly] } },
    });

    const onMcp = await postMcp(app, { Origin: mcpOnly, Authorization: 'Bearer psp_unknown' });
    const onApi = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}`, Origin: mcpOnly } });

    expect(onMcp.status).toBe(401);
    expect(onApi.status).toBe(403);
  });
});
