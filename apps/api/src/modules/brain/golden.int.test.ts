import { ActorId, ChatConversationSummary, ErrorResponse, GoldenDecisionResponse, ListGoldenReviewOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { createClient, loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, ORIGIN, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let token: string;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
  token = await loginOverHttp(appWith().app, 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

function appWith(options: { core?: ApiCore } = {}) {
  const app = createApp({ core: options.core ?? core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: memoryLogger().logger });
  return { app, client: createClient(app, token) };
}

const key = () => randomUUID();
const base = () => `/workspaces/${aurora.id}`;
const QUESTION = 'Which tasks are due this week?';

async function candidateRow(id: string) {
  const { rows } = await testDb.pool.query<{ state: string; cause: string; note: string | null; decided_by_actor_id: string | null }>(
    'SELECT state, cause, note, decided_by_actor_id FROM golden_review_queue WHERE id = $1',
    [id],
  );
  return rows[0];
}

describe('[api:golden-end-to-end] from the rating in the chat to the decision in the queue', () => {
  it('[api:golden-end-to-end] the negative rating becomes a candidate, the queue lists it, the decision writes; agent 403, MCP token 401 and wrong Origin 403', async () => {
    const { app, client } = appWith();
    const created = await client.post(`${base()}/chat/conversations`, key(), {});
    expect(created.status).toBe(201);
    const conversationId = ChatConversationSummary.parse(await created.json()).id;
    const sent = await app.request(`${base()}/chat/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ messageId: randomUUID(), text: QUESTION, context: [], provider: 'fake', model: 'fake-chat' }),
    });
    expect(sent.status).toBe(200);
    const done = (await readSse(sent)).events.find((event) => event.type === 'done');
    if (done?.type !== 'done') throw new Error('the response should finish');
    const answerId = done.message.id;

    const rated = await client.put(`${base()}/chat/conversations/${conversationId}/messages/${answerId}/rating`, key(), { rating: 'down', reason: 'wrong_source', note: 'cited the wrong one' });
    expect(rated.status).toBe(200);

    const listed = await client.get(`${base()}/golden-review?state=pending`);
    expect(listed.status).toBe(200);
    const page = ListGoldenReviewOutput.parse(await listed.json());
    expect(page.pendingCount).toBe(1);
    const [candidate] = page.items;
    expect(candidate).toMatchObject({
      state: 'pending',
      cause: 'ranking',
      suggestedCause: 'ranking',
      rating: { reason: 'wrong_source', note: 'cited the wrong one' },
      conversation: { id: conversationId },
      question: { markdown: QUESTION },
      answer: { id: answerId, markdown: done.message.markdown, status: 'done' },
    });
    const candidateId = candidate?.id ?? '';

    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    const agent = appWith({ core: asAgent });
    expect((await agent.client.get(`${base()}/golden-review`)).status).toBe(403);
    expect((await agent.client.post(`${base()}/golden-review/${candidateId}/decision`, key(), { decision: 'accept' })).status).toBe(403);
    const mcpToken = (await core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in mcpToken)) throw new Error('no token');
    expect((await app.request(`${base()}/golden-review`, { headers: { Authorization: `Bearer ${mcpToken.token}` } })).status).toBe(401);
    const badOrigin = await app.request(`${base()}/golden-review/${candidateId}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `physalis_session=${token}`, Origin: 'http://malicious.example', 'Idempotency-Key': key() },
      body: JSON.stringify({ decision: 'accept' }),
    });
    expect(badOrigin.status).toBe(403);
    expect(await candidateRow(candidateId)).toMatchObject({ state: 'pending', decided_by_actor_id: null });

    const decisionKey = key();
    const decide = () =>
      app.request(`${base()}/golden-review/${candidateId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: `physalis_session=${token}`, Origin: ORIGIN, 'Idempotency-Key': decisionKey },
        body: JSON.stringify({ decision: 'accept', cause: 'context', note: 'the list context was missing' }),
      });
    const decided = await decide();
    expect(decided.status).toBe(200);
    expect(GoldenDecisionResponse.parse(await decided.json()).candidate).toMatchObject({ state: 'accepted', cause: 'context', suggestedCause: 'ranking', note: 'the list context was missing', decidedByActorId: aurora.userActorId });
    expect(await candidateRow(candidateId)).toEqual({ state: 'accepted', cause: 'context', note: 'the list context was missing', decided_by_actor_id: aurora.userActorId });

    const replayed = await decide();
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
    const again = await client.post(`${base()}/golden-review/${candidateId}/decision`, key(), { decision: 'reject' });
    expect(again.status).toBe(422);
    expect(ErrorResponse.parse(await again.json()).error.details?.issues).toEqual([{ path: ['candidateId'], code: 'candidate_decided' }]);
    const unrate = await client.delete(`${base()}/chat/conversations/${conversationId}/messages/${answerId}/rating`, key());
    expect(unrate.status).toBe(422);
    expect(ErrorResponse.parse(await unrate.json()).error.details?.issues).toEqual([{ path: ['messageId'], code: 'rating_reviewed' }]);
    const accepted = ListGoldenReviewOutput.parse(await (await client.get(`${base()}/golden-review?state=accepted`)).json());
    expect(accepted.items.map((item) => item.id)).toEqual([candidateId]);
    expect(accepted.pendingCount).toBe(0);
  });
});
