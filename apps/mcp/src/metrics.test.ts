import { notFound } from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_SEARCH } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, post } from '../test-kit/harness.ts';

const installed = installMetrics();
afterAll(async () => {
  await installed.dispose();
});
beforeEach(() => {
  installed.reset();
});

describe('[api:metric-chat-and-mcp] MCP', () => {
  it('[api:metric-chat-and-mcp] each tool call counts the tool and the outcome: ok for the one that responded, error for the one the core refused and for the invalid-argument one', async () => {
    const { app } = createTestMcp({ core: { search: () => Promise.resolve(EMPTY_SEARCH), getTask: () => Promise.reject(new DomainFailure(notFound('task'))) } });

    expect((await callTool(app, 'search', { q: 'secret script' })).isError).toBeUndefined();
    expect((await callTool(app, 'search', { q: 'other term' })).isError).toBeUndefined();
    expect((await callTool(app, 'get_item', { id: 'TASK-9' })).isError).toBe(true);
    expect((await callTool(app, 'search', {})).isError).toBe(true);

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.mcpToolCalls)).toEqual([
      { attributes: { 'physalis.tool': 'search', 'physalis.outcome': 'ok' }, value: 2 },
      { attributes: { 'physalis.tool': 'get_item', 'physalis.outcome': 'error' }, value: 1 },
      { attributes: { 'physalis.tool': 'search', 'physalis.outcome': 'error' }, value: 1 },
    ]);
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.mcpToolCalls))).not.toContain('script');
  });

  it('[api:metric-chat-and-mcp] a request above the token limit counts the 429, and the one that went through does not', async () => {
    const { app } = createTestMcp({ deps: { rateLimitPerMinute: 1 } });
    const listTools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

    expect((await post(app, listTools)).status).toBe(200);
    expect((await post(app, listTools)).status).toBe(429);
    expect((await post(app, listTools)).status).toBe(429);

    expect((await installed.collect()).points(METRIC_NAMES.mcpRateLimited)).toEqual([{ attributes: {}, value: 2 }]);
  });
});
