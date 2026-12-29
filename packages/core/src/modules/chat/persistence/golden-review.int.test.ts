import { randomUUID } from 'node:crypto';
import { CHAT_FEEDBACK_REASONS, EVAL_RUN_KINDS, EVAL_RUN_STATUSES, GOLDEN_CAUSES, GOLDEN_REVIEW_STATES, type ChatFeedbackReason, type ChatPart, type ExecutionContextInput } from '@physalis/contracts';
import { activity, files, goldenReviewQueue } from '@physalis/db';
import {
  createChatConversation,
  createCoreFixture,
  createUserActor,
  domainErrorOf,
  idempotencyEntries,
  insertChatMessage,
  insertFileRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { goldenCauseOf } from '../domain/chat.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the queue');
  exporter.reset();
});

const key = () => `k-${randomUUID()}`;

const CITATION = { n: 1, kind: 'task', ref: 'TASK-1', title: 'Supplier contract', revision: 2, excerpt: 'due on Friday', where: 'Operations', fileId: null } as const;

interface Answered {
  readonly conversationId: string;
  readonly questionId: string;
  readonly answerId: string;
}

async function answered(ctx: ExecutionContextInput, question: string, answer: string, title = 'Contract deadline'): Promise<Answered> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: ctx.workspaceId, authorActorId: ctx.actorId, title });
  const asked = await insertChatMessage(testDb.db, { workspaceId: ctx.workspaceId, conversationItemId: item.id, authorActorId: ctx.actorId, parts: [{ type: 'text', text: question }] });
  const parts: ChatPart[] = [
    { type: 'text', text: answer },
    { type: 'citations', items: [CITATION] },
    { type: 'claims', unsupported: 2 },
  ];
  const reply = await insertChatMessage(testDb.db, { workspaceId: ctx.workspaceId, conversationItemId: item.id, role: 'assistant', parts });
  return { conversationId: item.id, questionId: asked.id, answerId: reply.id };
}

async function rateDown(ctx: ExecutionContextInput, target: Answered, reason: ChatFeedbackReason, note?: string): Promise<string> {
  await core.rateChatMessage(ctx, target.conversationId, target.answerId, { rating: 'down', reason, ...(note === undefined ? {} : { note }) }, key());
  const page = await core.listGoldenReview(ctx, { limit: 50 });
  const found = page.items.find((candidate) => candidate.answer.id === target.answerId);
  if (found === undefined) throw new Error('the candidate should be in the queue');
  return found.id;
}

async function activityCount(workspaceId: string): Promise<number> {
  const [row] = await testDb.db.select({ total: count() }).from(activity).where(eq(activity.workspaceId, workspaceId));
  return row?.total ?? 0;
}

const agentOf = (owner: CoreFixture) => ({ workspaceId: owner.workspaceId, actorId: owner.agentActorId });

describe('[core:golden-list] the queue of the person', () => {
  it('[core:golden-list] lists from the newest to the oldest, with the question, the answer, the citations and the cause suggested by the reason', async () => {
    const first = await answered(fx.ctx, 'What is the deadline of the contract?', 'The deadline is Friday [1].');
    const firstId = await rateDown(fx.ctx, first, 'wrong_source', 'cited the wrong task');
    const second = await answered(fx.ctx, 'Who takes care of the budget?', 'Nobody.', 'Budget');
    const secondId = await rateDown(fx.ctx, second, 'not_found');
    const page = await core.listGoldenReview(fx.ctx, {});
    expect(page.pendingCount).toBe(2);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((candidate) => candidate.id)).toEqual([secondId, firstId]);
    expect(page.items[1]).toEqual({
      id: firstId,
      state: 'pending',
      cause: 'ranking',
      suggestedCause: 'ranking',
      rating: { reason: 'wrong_source', note: 'cited the wrong task' },
      conversation: { id: first.conversationId, title: 'Contract deadline' },
      question: { id: first.questionId, markdown: 'What is the deadline of the contract?' },
      answer: { id: first.answerId, markdown: 'The deadline is Friday [1].', status: 'done', citations: [CITATION], unsupportedClaims: 2 },
      createdAt: page.items[1]?.createdAt,
      decidedAt: null,
      decidedByActorId: null,
      note: null,
    });
    expect(Date.parse(page.items[1]?.createdAt ?? '')).toBeGreaterThan(0);
    expect(page.items[0]).toMatchObject({ cause: 'search', suggestedCause: 'search', conversation: { title: 'Budget' } });
    const span = exporter.getFinishedSpans().filter((finished) => finished.name === 'golden.list').at(-1);
    expect(span?.attributes).toMatchObject({ feature: 'golden', 'golden.result_count': 2 });
  });

  it('[core:chat-citation-downloadable-file] in the queue and in the decision, the citation only carries the fileId of the file the person can download now', async () => {
    const fileOf = async (title: string, ref: string) => {
      const { item } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title, ref });
      await testDb.db.execute(sql`update files set state = 'available', size_bytes = 10, sha256 = ${'b'.repeat(64)}, available_at = now() where item_id = ${item.id}`);
      return item;
    };
    const kept = await fileOf('stays.pdf', 'FILE-1');
    const gone = await fileOf('pending.pdf', 'FILE-2');
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const citations = [kept, gone].map((file, index) => ({ n: index + 1, kind: 'file', ref: file.ref, title: file.title, revision: 1, excerpt: 'passage', where: null, fileId: file.id }) as const);
    const reply = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', parts: [{ type: 'citations', items: citations }] });
    const id = await rateDown(fx.ctx, { conversationId: item.id, questionId: '', answerId: reply.id }, 'wrong_source');
    const fileIdsIn = (candidate: { readonly answer: { readonly citations: readonly { readonly fileId: string | null }[] } } | undefined) =>
      candidate?.answer.citations.map((citation) => citation.fileId);
    expect(fileIdsIn((await core.listGoldenReview(fx.ctx, {})).items[0])).toEqual([kept.id, gone.id]);

    await testDb.db.update(files).set({ state: 'pending' }).where(eq(files.itemId, gone.id));
    expect(fileIdsIn((await core.listGoldenReview(fx.ctx, {})).items[0])).toEqual([kept.id, null]);
    const decided = await core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept' }, key());
    expect(fileIdsIn(decided.response.candidate)).toEqual([kept.id, null]);
  });

  it('[core:golden-list] the answer with no question before it comes out with question null', async () => {
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const reply = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'stopped' });
    const id = await rateDown(fx.ctx, { conversationId: item.id, questionId: '', answerId: reply.id }, 'other');
    const [candidate] = (await core.listGoldenReview(fx.ctx, {})).items;
    expect(candidate).toMatchObject({ id, question: null, answer: { status: 'stopped', citations: [], unsupportedClaims: 0 }, cause: 'other' });
  });

  it('[core:golden-list] keyset: pages without repeating or skipping, cursor tied to the state, filter by state', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) ids.push(await rateDown(fx.ctx, await answered(fx.ctx, `Question ${String(index)}`, 'Answer'), 'outdated'));
    const expected = [...ids].reverse();
    const first = await core.listGoldenReview(fx.ctx, { state: 'pending', limit: 2 });
    const second = await core.listGoldenReview(fx.ctx, { state: 'pending', limit: 2, cursor: first.nextCursor });
    const third = await core.listGoldenReview(fx.ctx, { state: 'pending', limit: 2, cursor: second.nextCursor });
    expect([...first.items, ...second.items, ...third.items].map((candidate) => candidate.id)).toEqual(expected);
    expect(third.nextCursor).toBeNull();
    expect(await domainErrorOf(core.listGoldenReview(fx.ctx, { state: 'accepted', cursor: first.nextCursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    await core.decideGoldenCandidate(fx.ctx, ids[0] ?? '', { decision: 'accept' }, key());
    await core.decideGoldenCandidate(fx.ctx, ids[1] ?? '', { decision: 'reject' }, key());
    expect((await core.listGoldenReview(fx.ctx, { state: 'accepted' })).items.map((candidate) => candidate.id)).toEqual([ids[0]]);
    expect((await core.listGoldenReview(fx.ctx, { state: 'rejected' })).items.map((candidate) => candidate.id)).toEqual([ids[1]]);
    const pending = await core.listGoldenReview(fx.ctx, { state: 'pending' });
    expect(pending.items).toHaveLength(3);
    expect(pending.pendingCount).toBe(3);
    expect((await core.listGoldenReview(fx.ctx, {})).items).toHaveLength(5);
  });

  it('[core:golden-list] only the ratings of the person itself: another person and another workspace do not see them; a deleted conversation leaves the list and the count', async () => {
    const mine = await rateDown(fx.ctx, await answered(fx.ctx, 'Question of Mine', 'Answer of Mine'), 'not_found');
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const otherCtx = { workspaceId: fx.workspaceId, actorId: actor.id };
    const theirs = await rateDown(otherCtx, await answered(otherCtx, 'Question of theirs', 'Answer'), 'other');
    expect((await core.listGoldenReview(fx.ctx, {})).items.map((candidate) => candidate.id)).toEqual([mine]);
    expect((await core.listGoldenReview(otherCtx, {})).items.map((candidate) => candidate.id)).toEqual([theirs]);
    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace of the queue');
    expect(await core.listGoldenReview(elsewhere.ctx, {})).toEqual({ items: [], nextCursor: null, pendingCount: 0 });

    const doomed = await answered(fx.ctx, 'It will be deleted', 'Answer');
    await rateDown(fx.ctx, doomed, 'outdated');
    expect((await core.listGoldenReview(fx.ctx, {})).pendingCount).toBe(2);
    await core.deleteConversation(fx.ctx, doomed.conversationId, key());
    const after = await core.listGoldenReview(fx.ctx, {});
    expect(after.items.map((candidate) => candidate.id)).toEqual([mine]);
    expect(after.pendingCount).toBe(1);
    const [rows] = await testDb.db.select({ total: count() }).from(goldenReviewQueue).where(eq(goldenReviewQueue.workspaceId, fx.workspaceId));
    expect(rows?.total).toBe(3);
  });

  it('[core:golden-list] agent is forbidden', async () => {
    expect(await domainErrorOf(core.listGoldenReview(agentOf(fx), {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:golden-decision] deciding a candidate', () => {
  it('[core:golden-decision] accepting with the suggested cause writes the state, cause, who, when and the note, without activity', async () => {
    const id = await rateDown(fx.ctx, await answered(fx.ctx, 'Question', 'Answer'), 'missing_context');
    const before = await activityCount(fx.workspaceId);
    const { response, replayed } = await core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept', note: '  the doc was missing  ' }, key());
    expect(replayed).toBe(false);
    expect(response.candidate).toMatchObject({ id, state: 'accepted', cause: 'context', suggestedCause: 'context', decidedByActorId: fx.actorId, note: 'the doc was missing' });
    const decidedAt = Date.parse(response.candidate.decidedAt ?? '');
    expect(decidedAt).toBeGreaterThanOrEqual(Date.parse(response.candidate.createdAt));
    expect(Math.abs(decidedAt - Date.now())).toBeLessThan(60_000);
    expect(await activityCount(fx.workspaceId)).toBe(before);
    const span = exporter.getFinishedSpans().find((finished) => finished.name === 'golden.decide');
    expect(span?.attributes).toMatchObject({ feature: 'golden', 'golden.decision': 'accept', 'golden.cause': 'context' });
  });

  it('[core:golden-decision] accepting with the corrected cause; rejecting keeps the cause', async () => {
    const corrected = await rateDown(fx.ctx, await answered(fx.ctx, 'P1', 'R1'), 'not_found');
    const accepted = await core.decideGoldenCandidate(fx.ctx, corrected, { decision: 'accept', cause: 'ranking' }, key());
    expect(accepted.response.candidate).toMatchObject({ state: 'accepted', cause: 'ranking', suggestedCause: 'search', note: null });
    const refused = await rateDown(fx.ctx, await answered(fx.ctx, 'P2', 'R2'), 'wrong_reasoning');
    const rejected = await core.decideGoldenCandidate(fx.ctx, refused, { decision: 'reject', note: 'the answer was right' }, key());
    expect(rejected.response.candidate).toMatchObject({ state: 'rejected', cause: 'reasoning', note: 'the answer was right', decidedByActorId: fx.actorId });
  });

  it('[core:golden-decision] the repetition returns the stored response; the second decision is candidate_decided', async () => {
    const id = await rateDown(fx.ctx, await answered(fx.ctx, 'P', 'R'), 'outdated');
    const same = key();
    const first = await core.decideGoldenCandidate(fx.ctx, id, { decision: 'reject' }, same);
    expect(await core.decideGoldenCandidate(fx.ctx, id, { decision: 'reject' }, same)).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['candidateId'], code: 'candidate_decided' }],
    });
    expect(await domainErrorOf(core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept' }, same))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:golden-decision] a candidate of another person, from another workspace or non-existent is not_found; agent is forbidden without consuming the key', async () => {
    const id = await rateDown(fx.ctx, await answered(fx.ctx, 'P', 'R'), 'other');
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const notFound = { kind: 'not_found', resource: 'golden_candidate' };
    expect(await domainErrorOf(core.decideGoldenCandidate({ workspaceId: fx.workspaceId, actorId: actor.id }, id, { decision: 'accept' }, key()))).toEqual(notFound);
    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace of the decision');
    expect(await domainErrorOf(core.decideGoldenCandidate(elsewhere.ctx, id, { decision: 'accept' }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.decideGoldenCandidate(fx.ctx, randomUUID(), { decision: 'accept' }, key()))).toEqual(notFound);
    const entries = (await idempotencyEntries(testDb.db, fx.workspaceId)).length;
    expect(await domainErrorOf(core.decideGoldenCandidate(agentOf(fx), id, { decision: 'accept' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toHaveLength(entries);
    expect((await core.listGoldenReview(fx.ctx, {})).items[0]).toMatchObject({ id, state: 'pending' });
  });

  it('[core:golden-decision] a candidate from a deleted conversation is not_found when deciding, and the row stays', async () => {
    const target = await answered(fx.ctx, 'P', 'R');
    const id = await rateDown(fx.ctx, target, 'other');
    await core.deleteConversation(fx.ctx, target.conversationId, key());
    expect(await domainErrorOf(core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept' }, key()))).toEqual({ kind: 'not_found', resource: 'golden_candidate' });
    const [row] = await testDb.db.select({ state: goldenReviewQueue.state }).from(goldenReviewQueue).where(eq(goldenReviewQueue.id, id));
    expect(row?.state).toBe('pending');
  });

  it('[core:golden-decision] after deciding, withdrawing the rating is rating_reviewed, and a new negative one does not change the candidate', async () => {
    const target = await answered(fx.ctx, 'P', 'R');
    const id = await rateDown(fx.ctx, target, 'not_found');
    await core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept', cause: 'ranking' }, key());
    expect(await domainErrorOf(core.unrateChatMessage(fx.ctx, target.conversationId, target.answerId, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['messageId'], code: 'rating_reviewed' }],
    });
    await core.rateChatMessage(fx.ctx, target.conversationId, target.answerId, { rating: 'down', reason: 'outdated' }, key());
    const [candidate] = (await core.listGoldenReview(fx.ctx, {})).items;
    expect(candidate).toMatchObject({ id, state: 'accepted', cause: 'ranking', rating: { reason: 'outdated' }, suggestedCause: 'outdated' });
  });
});

describe('[core:concurrent-golden-decision] two decisions at the same time', () => {
  it('[core:concurrent-golden-decision] one wins, the other is candidate_decided, and the row has a single decision', async () => {
    const id = await rateDown(fx.ctx, await answered(fx.ctx, 'P', 'R'), 'not_found');
    const results = await Promise.allSettled([
      core.decideGoldenCandidate(fx.ctx, id, { decision: 'accept', cause: 'context', note: 'accepted' }, key()),
      core.decideGoldenCandidate(fx.ctx, id, { decision: 'reject', note: 'refused' }, key()),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.flatMap((result): unknown[] => (result.status === 'rejected' ? [result.reason] : []));
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const [loser] = rejected;
    expect(loser instanceof DomainFailure ? loser.error : loser).toEqual({ kind: 'validation', issues: [{ path: ['candidateId'], code: 'candidate_decided' }] });
    const [row] = await testDb.db.select().from(goldenReviewQueue).where(eq(goldenReviewQueue.id, id));
    const winner = fulfilled[0]?.status === 'fulfilled' ? fulfilled[0].value.response.candidate : undefined;
    expect(row).toMatchObject({ state: winner?.state, cause: winner?.cause, note: winner?.note });
    expect(row?.state === 'accepted' ? row.note === 'accepted' && row.cause === 'context' : row?.note === 'refused' && row.cause === 'search').toBe(true);
  });
});

describe('[core:golden-database-enum] the enums of the contract are the ones of the database', () => {
  async function enumValues(name: string): Promise<string[]> {
    const { rows } = await testDb.pool.query<{ value: string }>(`SELECT unnest(enum_range(NULL::${name}))::text AS value`);
    return rows.map((row) => row.value);
  }

  it('[core:golden-database-enum] GOLDEN_CAUSES, GOLDEN_REVIEW_STATES, and the types and states of the round match; the goldenCauseOf covers all the causes', async () => {
    expect(await enumValues('golden_cause')).toEqual([...GOLDEN_CAUSES]);
    expect(await enumValues('golden_review_state')).toEqual([...GOLDEN_REVIEW_STATES]);
    expect(await enumValues('eval_run_kind')).toEqual([...EVAL_RUN_KINDS]);
    expect(await enumValues('eval_run_status')).toEqual([...EVAL_RUN_STATUSES]);
    expect(await enumValues('chat_feedback_reason')).toEqual([...CHAT_FEEDBACK_REASONS]);
    expect(new Set([...CHAT_FEEDBACK_REASONS, null].map((reason) => goldenCauseOf(reason)))).toEqual(new Set(GOLDEN_CAUSES));
  });

  it('[core:golden-database-enum] EVAL_CATEGORIES is not a database enum: the categories live only in the contract and in the metrics JSON', async () => {
    const { rows } = await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM pg_type WHERE typname LIKE 'eval_categor%'`);
    expect(rows[0]?.total).toBe(0);
  });
});
