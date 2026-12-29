import { ActorId, ChatUsageOutput, ErrorResponse } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createUserActor, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { asAiResolver, memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date());
let testDb: TestDb;
let core: ApiCore;
let token: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

const appFor = (apiCore: ApiCore) => createApp({ core: apiCore, ai: asAiResolver(TEST_AI), clock, config: TEST_CONFIG, logger: memoryLogger().logger });

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
  token = await loginOverHttp(appFor(core), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const key = () => randomUUID();
const base = (workspace: SeededWorkspace) => `/workspaces/${workspace.id}/chat/conversations`;
const get = (apiCore: ApiCore, url: string) => appFor(apiCore).request(url, { headers: { Authorization: `Bearer ${token}` } });
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const QUESTION = 'Which tasks are due this week?';

async function talk(workspace: SeededWorkspace): Promise<string> {
  const response = await appFor(core).request(`/workspaces/${workspace.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messageId: randomUUID(), text: QUESTION, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  if (start?.type !== 'start' || events.at(-1)?.type !== 'done') throw new Error('the conversation should finish');
  return start.conversationId;
}

describe('export and usage over HTTP', () => {
  it('[api:chat-export] downloads the real conversation as Markdown, and the usage shows the successful call to the fake provider', async () => {
    const id = await talk(aurora);

    const exported = await get(core, `${base(aurora)}/${id}/export?format=md`);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    const disposition = exported.headers.get('Content-Disposition') ?? '';
    expect(disposition).toMatch(/^attachment; filename="which-tasks-are-due-this-week-\d{4}-\d{2}-\d{2}\.md"; filename\*=UTF-8''Which%20tasks%20are%20due%20this%20week%3F-\d{4}-\d{2}-\d{2}\.md$/);
    const text = await exported.text();
    expect(text).toMatch(/^# Which tasks are due this week\?\n\nStarted on [A-Z][a-z]{2} \d{1,2}, \d{4} · 1 question\n\n## Question \([A-Z][a-z]{2} \d{1,2}, \d{4} \d{1,2}:\d{2} [AP]M\)\n\nWhich tasks are due this week\?\n\n### Response — Test provider Test reply\n/);

    const usage = ChatUsageOutput.parse(await (await get(core, `${base(aurora)}/${id}/usage`)).json());
    expect(usage.byModel).toHaveLength(1);
    expect(usage.byModel[0]).toMatchObject({ provider: 'fake', providerKind: 'cloud', model: 'fake-chat', modelName: 'Test reply', calls: 1 });
    expect(usage.total).toEqual({ calls: 1, inputTokens: usage.byModel[0]?.inputTokens, outputTokens: usage.byModel[0]?.outputTokens, costMicros: usage.byModel[0]?.costMicros });
    expect(usage.total.inputTokens).toBeGreaterThan(0);

    expect((await get(core, `${base(aurora)}/${id}/export?format=pdf`)).status).toBe(422);
  });

  it('[api:chat-conversation-isolation] the conversation of another person, one from another workspace and a non-existent one get 404; the agent 403; the MCP token 401; nothing is written', async () => {
    const mine = await talk(aurora);
    const { actor } = await createUserActor(testDb.db, { workspaceId: aurora.id });
    const theirs = (await core.createConversation({ workspaceId: aurora.id, actorId: actor.id }, {}, key())).response.id;
    const ofBreeze = await talk(breeze);
    const created = (await core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in created)) throw new Error('no token');
    const before = await databaseFingerprint(testDb.pool);

    const paths = (id: string, workspace = aurora) => [`${base(workspace)}/${id}/export?format=md`, `${base(workspace)}/${id}/usage`];
    for (const url of [...paths(theirs), ...paths(randomUUID()), ...paths(ofBreeze), ...paths(mine, breeze)]) {
      const response = await get(core, url);
      expect(response.status, url).toBe(404);
      expect((await errorOf(response)).details, url).toEqual({ resource: 'conversation' });
      expect(response.headers.get('Content-Disposition')).toBeNull();
    }

    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    for (const url of paths(mine)) expect((await get(asAgent, url)).status, url).toBe(403);

    for (const url of paths(mine)) {
      expect((await appFor(core).request(url, { headers: { Authorization: `Bearer ${created.token}` } })).status, url).toBe(401);
      expect((await appFor(core).request(url)).status, url).toBe(401);
    }
    expect(await databaseFingerprint(testDb.pool)).toEqual(before);
  });
});
