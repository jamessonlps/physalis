import { CreateTaskToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, newAgentGrant, newReadToken, openTestDb, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, rawPost, recordingJobQueue, startApi, structured, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

const RawToolCall = z.object({ result: z.object({ content: z.array(z.unknown()), structuredContent: z.record(z.string(), z.unknown()) }) });

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

async function withClient<T>(token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(api.mcpUrl, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

function textEqualsStructured(reply: ToolReply): void {
  expect(reply.content).toHaveLength(1);
  expect(reply.content[0]).toEqual({ type: 'text', text: JSON.stringify(reply.structuredContent) });
  expect(JSON.parse(JSON.stringify(reply.structuredContent))).toEqual(reply.structuredContent);
}

describe('[api:mcp-text-equals-structured] the text of every tool response is the JSON of structuredContent', () => {
  it('[api:mcp-text-equals-structured] a success and the errors validation, not_found, forbidden and conflict idempotency, all with the text equal to the JSON', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    await withClient(grant.token, async (mcp) => {
      const created = await mcp.call('create_task', { listId: world.listInFolder, title: 'Text same as JSON', idempotencyKey: 'parity-1' });
      expect(structured(created, CreateTaskToolOutput).replayed).toBe(false);
      textEqualsStructured(created);

      const invalid = await mcp.call('create_task', { listId: 'not-a-uuid', title: '', idempotencyKey: 'parity-2' });
      expect(errorOf(invalid).code).toBe('validation');
      textEqualsStructured(invalid);

      const missing = await mcp.call('get_item', { ref: 'TASK-999999' });
      expect(errorOf(missing).code).toBe('not_found');
      textEqualsStructured(missing);

      const conflict = await mcp.call('create_task', { listId: world.listInFolder, title: 'Another body, the same key', idempotencyKey: 'parity-1' });
      expect(errorOf(conflict)).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
      textEqualsStructured(conflict);
    });

    const reader = await newReadToken(core, world, testDb, undefined);
    await withClient(reader.token, async (mcp) => {
      const forbidden = await mcp.call('create_space', { name: 'No session', idempotencyKey: 'parity-4' });
      expect(errorOf(forbidden)).toMatchObject({ code: 'forbidden', details: { scope: 'structure:write' } });
      textEqualsStructured(forbidden);
    });
  });

  it('[api:mcp-text-equals-structured] the raw JSON-RPC body carries one text block with the compact JSON, with no indentation', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const reply = await rawPost(api.port, {
      headers: { Authorization: `Bearer ${reader.token}` },
      body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_tags', arguments: {} } },
    });
    expect(reply.status).toBe(200);
    const { result } = RawToolCall.parse(JSON.parse(reply.body));
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    const structuredContent = result.structuredContent;
    expect(JSON.stringify(structuredContent)).not.toContain('\n');
  });
});
