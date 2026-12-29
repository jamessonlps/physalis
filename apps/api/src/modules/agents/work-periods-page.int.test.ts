import { CreateConnectionResponse, ErrorResponse, ListWorkPeriodsOutput, type ConnectionSummary } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const T0 = new Date('2026-12-18T12:00:00.000Z');
const clock = movableClock(T0);
const HOUR_MS = 3_600_000;

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let client: ContractClient;
let aurora: SeededWorkspace;
let counter = 0;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  client = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const urlOf = (query: string) => `/workspaces/${aurora.id}/agent-sessions${query}`;

async function createConnection(name: string): Promise<ConnectionSummary> {
  const response = await client.post(`/workspaces/${aurora.id}/connections`, `connection-${String((counter += 1))}`, {
    name,
    scopes: ['tasks:write'],
    places: [{ kind: 'workspace' }],
  });
  expect(response.status).toBe(201);
  return CreateConnectionResponse.parse(await response.json()).connection;
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:work-periods-page] GET /agent-sessions with limit and cursor', () => {
  it('[api:work-periods-page] 25 periods come as 20 and a cursor, then the other 5 with no repeat; each one brings the connection and the totals', async () => {
    clock.set(T0);
    const connection = await createConnection('Connection of the pages');
    const listId = aurora.lists.at(0)?.id ?? '';
    const ctx = { workspaceId: aurora.id, actorId: connection.agent.id, tokenId: connection.id };
    for (let index = 0; index < 25; index++) {
      const when = new Date(T0.getTime() + index * HOUR_MS);
      const task = (await core.createTask(ctx, { listId, title: `Task ${String(index)}` }, `page-${String(index)}`, when)).response;
      if (index % 5 === 0) await core.addAgentComment(ctx, task.id, { bodyMd: 'Comment' }, `comment-${String(index)}`, when);
    }
    clock.set(new Date(T0.getTime() + 30 * HOUR_MS));

    const first = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${connection.id}`))).json());
    const second = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${connection.id}&cursor=${encodeURIComponent(first.nextCursor ?? '')}`))).json());

    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((period) => period.id)).size).toBe(25);
    expect(all.every((period) => period.connectionId === connection.id)).toBe(true);
    expect(all.find((period) => period.startedAt === T0.toISOString())?.totals).toEqual([
      { operation: 'create_task', count: 1 },
      { operation: 'add_comment', count: 1 },
    ]);
    expect(first.items[0]?.totals).toEqual([{ operation: 'create_task', count: 1 }]);
    const small = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${connection.id}&limit=3`))).json());
    expect(small.items.map((period) => period.id)).toEqual(first.items.slice(0, 3).map((period) => period.id));
    expect(small.nextCursor).not.toBeNull();
  });

  it('[api:work-periods-page] two connections writing interleaved give full pages of only their own periods', async () => {
    const first = await createConnection('Interleaved A');
    const second = await createConnection('Interleaved B');
    const listId = aurora.lists.at(0)?.id ?? '';
    const ctxOf = (connection: ConnectionSummary) => ({ workspaceId: aurora.id, actorId: connection.agent.id, tokenId: connection.id });
    for (let index = 0; index < 25; index++) {
      await core.createTask(ctxOf(first), { listId, title: `A ${String(index)}` }, `inter-a-${String(index)}`, new Date(T0.getTime() + index * 2 * HOUR_MS));
      await core.createTask(ctxOf(second), { listId, title: `B ${String(index)}` }, `inter-b-${String(index)}`, new Date(T0.getTime() + (index * 2 + 1) * HOUR_MS));
    }
    clock.set(new Date(T0.getTime() + 100 * HOUR_MS));

    for (const mine of [first, second]) {
      const page = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${mine.id}`))).json());
      const rest = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${mine.id}&cursor=${encodeURIComponent(page.nextCursor ?? '')}`))).json());
      expect(page.items).toHaveLength(20);
      expect(rest.items).toHaveLength(5);
      expect(rest.nextCursor).toBeNull();
      const all = [...page.items, ...rest.items];
      expect(new Set(all.map((period) => period.id)).size).toBe(25);
      expect(all.every((period) => period.connectionId === mine.id)).toBe(true);
    }
  });

  it('[api:work-periods-page] a limit out of the range is 422 and a cursor of another connection or a made-up one is 422 on the cursor', async () => {
    const connection = await createConnection('Connection from the refusal');
    const other = await createConnection('Other connection');
    const ctx = { workspaceId: aurora.id, actorId: other.agent.id, tokenId: other.id };
    for (let index = 0; index < 2; index++) await core.createTask(ctx, { listId: aurora.lists.at(0)?.id ?? '', title: `From another ${String(index)}` }, `another-${String(index)}`, new Date(T0.getTime() + index * HOUR_MS));
    clock.set(new Date(T0.getTime() + 5 * HOUR_MS));

    const tooMany = await client.get(urlOf(`?connectionId=${connection.id}&limit=101`));
    const none = await client.get(urlOf(`?connectionId=${connection.id}&limit=0`));
    const madeUp = await client.get(urlOf(`?connectionId=${connection.id}&cursor=made-up`));
    const foreign = ListWorkPeriodsOutput.parse(await (await client.get(urlOf(`?connectionId=${other.id}&limit=1`))).json());
    const mismatch = await client.get(urlOf(`?connectionId=${connection.id}&cursor=${encodeURIComponent(foreign.nextCursor ?? 'x')}`));

    expect(tooMany.status).toBe(422);
    expect(none.status).toBe(422);
    expect(madeUp.status).toBe(422);
    expect((await errorOf(madeUp)).details?.issues).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect(foreign.nextCursor).not.toBeNull();
    expect(mismatch.status).toBe(422);
    expect((await errorOf(mismatch)).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
  });

  it('[api:work-periods-page] the connection says who created it, and the openapi.json describes the new fields', async () => {
    const connection = await createConnection('Connection of the creator');

    expect(connection.createdBy).toEqual({ id: aurora.userActorId, name: 'Dev Physalis' });
    const document = JSON.stringify(createOpenApiDocument());
    for (const field of ['"createdBy"', '"connectionId"', '"totals"', '"nextCursor"']) expect(document).toContain(field);
    expect(document).toContain('Periods per page');
  });
});
