import type { ChatMessageOutput, ChatStreamEvent } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import type { ConversationRead } from '../workflows/chat';
import {
  applyChatEvent,
  liveMessagesOf,
  overlayMessages,
  placeholderAnswerOf,
  questionMessageOf,
  rereadUntilStopped,
  runChatTurn,
  settlementOf,
  STOPPED_REREAD_ATTEMPTS,
  STOPPED_REREAD_MS,
  stoppedAnswerIdOf,
  stoppedAnswerOf,
  type ChatLive,
  type ChatTurnOutcome,
  type PendingQuestion,
} from './chat-run';
import { ApiError } from '../core/errors';

const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const QUESTION = '019a0000-0000-7000-8000-000000000c02';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TASK = '019a0000-0000-7000-8000-000000000c04';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-11-19T12:00:00.000Z';
const PLACE = { workspaceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' };

const PENDING: PendingQuestion = {
  messageId: QUESTION,
  text: 'What is the deadline of TASK-12?',
  context: [
    { kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' },
    { kind: 'doc', id: ANSWER, label: 'Minutes' },
  ],
};

const USER_OUTPUT: ChatMessageOutput = {
  id: QUESTION,
  role: 'user',
  status: null,
  markdown: 'What is the deadline of TASK-12?',
  createdAt: AT,
  context: [{ kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' }],
  feedback: null,
};

const DONE_OUTPUT: ChatMessageOutput = {
  id: ANSWER,
  role: 'assistant',
  status: 'done',
  markdown: 'The deadline is Friday.',
  createdAt: AT,
  toolCalls: [{ id: 't1', kind: 'read', label: 'Read TASK-12', status: 'done', resultCount: 1 }],
  model: 'fake-chat',
  feedback: null,
};

const START: ChatStreamEvent = { type: 'start', conversationId: CONVERSATION, userMessage: USER_OUTPUT, assistantMessageId: ANSWER, provider: 'fake', model: 'fake-chat', traceId: TRACE };

function sending(): ChatLive {
  return {
    question: questionMessageOf(PENDING, AT),
    answer: placeholderAnswerOf('place', AT, 'Model A'),
    started: false,
    failure: null,
    pending: PENDING,
  };
}

async function* streamOf(events: ChatStreamEvent[], end?: Error): AsyncGenerator<ChatStreamEvent> {
  for (const event of events) {
    await Promise.resolve();
    yield event;
  }
  if (end !== undefined) throw end;
}

describe('[web-api:chat-web-live] the live reply', () => {
  it('[web-api:chat-web-live] start swaps the optimistic question for the stored one and gives the reply its id; tool upserts; delta appends', () => {
    let live = applyChatEvent(sending(), START, PLACE);
    expect(live.question).toEqual({ id: QUESTION, role: 'user', markdown: 'What is the deadline of TASK-12?', createdAt: AT, context: [{ kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' }] });
    expect(live.answer).toMatchObject({ id: ANSWER, status: 'streaming', markdown: '', model: 'Model A', toolCalls: [] });
    expect(live).toMatchObject({ started: true, failure: null, pending: null });

    live = applyChatEvent(live, { type: 'tool', call: { id: 't1', kind: 'search', label: 'Searched "deadline"', status: 'running', resultCount: null } }, PLACE);
    live = applyChatEvent(live, { type: 'tool', call: { id: 't2', kind: 'read', label: 'Read TASK-12', status: 'running', resultCount: null } }, PLACE);
    live = applyChatEvent(live, { type: 'tool', call: { id: 't1', kind: 'search', label: 'Searched "deadline"', status: 'done', resultCount: 3 } }, PLACE);
    expect(live.answer?.toolCalls).toEqual([
      { id: 't1', kind: 'search', label: 'Searched "deadline"', status: 'done', resultCount: 3 },
      { id: 't2', kind: 'read', label: 'Read TASK-12', status: 'running' },
    ]);

    live = applyChatEvent(live, { type: 'delta', text: 'The deadline ' }, PLACE);
    live = applyChatEvent(live, { type: 'delta', text: 'is Friday.' }, PLACE);
    expect(live.answer?.markdown).toBe('The deadline is Friday.');
  });

  it('[web-api:chat-web-live] in the retry there is no question; before start, tool and delta have nowhere to go', () => {
    const retrying: ChatLive = { question: null, answer: null, started: false, failure: null, pending: null };
    expect(applyChatEvent(retrying, { type: 'delta', text: 'x' }, PLACE)).toBe(retrying);
    expect(applyChatEvent(retrying, { type: 'tool', call: { id: 't', kind: 'read', label: 'Read', status: 'done', resultCount: 1 } }, PLACE)).toBe(retrying);
    const started = applyChatEvent(retrying, START, PLACE);
    expect(started.question).toBeNull();
    const bare: ChatLive = { ...retrying, answer: { id: ANSWER, role: 'assistant', markdown: '', createdAt: AT } };
    expect(applyChatEvent(bare, { type: 'tool', call: { id: 't', kind: 'read', label: 'Read', status: 'done', resultCount: 1 } }, PLACE).answer?.toolCalls).toEqual([
      { id: 't', kind: 'read', label: 'Read', status: 'done', resultCount: 1 },
    ]);
    expect(started.answer).toMatchObject({ id: ANSWER, status: 'streaming', createdAt: AT });
    expect(started.answer?.model).toBeUndefined();
  });

  it('[web-api:chat-web-live] done and failed swap in the stored message; failed keeps the failure', () => {
    const live = applyChatEvent(applyChatEvent(sending(), START, PLACE), { type: 'delta', text: 'The deadline' }, PLACE);
    const done = applyChatEvent(live, { type: 'done', message: DONE_OUTPUT }, PLACE);
    expect(done.answer).toMatchObject({ id: ANSWER, status: 'done', markdown: 'The deadline is Friday.', model: 'fake-chat' });
    expect(done.failure).toBeNull();
    const failed = applyChatEvent(live, { type: 'failed', message: { ...DONE_OUTPUT, status: 'failed', markdown: 'The deadline', errorCode: 'timeout' }, failure: { kind: 'provider', provider: 'fake', code: 'timeout' } }, PLACE);
    expect(failed.answer).toMatchObject({ id: ANSWER, status: 'failed', markdown: 'The deadline' });
    expect(failed.failure).toEqual({ kind: 'retry', reason: 'provider' });
  });

  it('[web-api:chat-web-live] the final message replaces the live one without duplicating, and the new one goes to the end', () => {
    const stored = [{ id: 'old', role: 'user' as const, markdown: 'Oi', createdAt: AT }];
    const live = applyChatEvent(applyChatEvent(sending(), START, PLACE), { type: 'done', message: DONE_OUTPUT }, PLACE);
    const once = overlayMessages(stored, liveMessagesOf(live));
    expect(once.map((message) => message.id)).toEqual(['old', QUESTION, ANSWER]);
    const twice = overlayMessages(once, [...liveMessagesOf(live), null]);
    expect(twice.map((message) => message.id)).toEqual(['old', QUESTION, ANSWER]);
    expect(twice[2]).toBe(live.answer);

  });

  it('[web-api:chat-web-live] stopping keeps the text that arrived, stopped, with no running query; a question without context carries no field', () => {
    const answer = placeholderAnswerOf(ANSWER, AT, undefined);
    expect(answer).toEqual({ id: ANSWER, role: 'assistant', status: 'streaming', markdown: '', createdAt: AT, toolCalls: [] });
    const running = { ...answer, markdown: 'Par', toolCalls: [{ id: 'a', kind: 'read' as const, label: 'Read', status: 'done' as const }, { id: 'b', kind: 'search' as const, label: 'Searched', status: 'running' as const }] };
    expect(stoppedAnswerOf(running)).toEqual({ ...running, status: 'stopped', toolCalls: [{ id: 'a', kind: 'read', label: 'Read', status: 'done' }] });
    const bare = { id: ANSWER, role: 'assistant' as const, markdown: 'x', createdAt: AT };
    expect(stoppedAnswerOf(bare)).toEqual({ ...bare, status: 'stopped' });
    expect(questionMessageOf({ messageId: QUESTION, text: 'Oi', context: [] }, AT)).toEqual({ id: QUESTION, role: 'user', markdown: 'Oi', createdAt: AT });
  });
});

describe('[web-api:chat-web-turn] the whole turn', () => {
  it('[web-api:chat-web-turn] resolves done, notifying at each step', async () => {
    const steps: ChatLive[] = [];
    const outcome = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () => Promise.resolve(streamOf([START, { type: 'delta', text: 'The deadline' }, { type: 'done', message: DONE_OUTPUT }])),
      signal: new AbortController().signal,
      onChange: (live) => steps.push(live),
    });
    expect(outcome.kind).toBe('done');
    expect(outcome.live.answer).toMatchObject({ id: ANSWER, status: 'done' });
    expect(steps.map((live) => live.answer?.markdown)).toEqual(['', 'The deadline', 'The deadline is Friday.']);
  });

  it('[web-api:chat-web-turn] resolves failed with the stream’s failure', async () => {
    const outcome = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () =>
        Promise.resolve(
          streamOf([START, { type: 'failed', message: { ...DONE_OUTPUT, status: 'failed', markdown: '', errorCode: 'ai_daily_limit' }, failure: { kind: 'limit', reason: 'ai_daily_limit', provider: 'fake', limitMicros: 1_000_000, resetsAt: AT } }]),
        ),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(outcome.kind).toBe('failed');
    expect(outcome.live.failure).toEqual({ kind: 'limit', providerId: 'fake', limit: '$1.00', resetsAt: AT });
  });

  it('[web-api:chat-web-turn] the abort becomes stopped with the text that arrived and no running query', async () => {
    const controller = new AbortController();
    const aborted = new DOMException('Stopped', 'AbortError');
    const outcome = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () =>
        Promise.resolve(
          (async function* () {
            yield* streamOf([START, { type: 'tool', call: { id: 't1', kind: 'search', label: 'Searched', status: 'running', resultCount: null } }, { type: 'delta', text: 'The deadline' }]);
            controller.abort();
            throw aborted;
          })(),
        ),
      signal: controller.signal,
      onChange: () => undefined,
    });
    expect(outcome.kind).toBe('stopped');
    expect(outcome.live.answer).toMatchObject({ id: ANSWER, status: 'stopped', markdown: 'The deadline', toolCalls: [] });
    expect(outcome.live).toMatchObject({ failure: null, pending: null });
  });

  it('[web-api:chat-web-turn] stopping before the reply, or with the stream that closes on its own after the abort, is also stopped', async () => {
    const before = new AbortController();
    before.abort();
    const early = await runChatTurn({ place: PLACE, live: sending(), open: () => Promise.reject(new DOMException('Stopped', 'AbortError')), signal: before.signal, onChange: () => undefined });
    expect(early.kind).toBe('stopped');
    expect(early.live).toMatchObject({ answer: null, pending: PENDING, failure: { kind: 'retry', reason: 'interrupted' } });
    expect(early.live.question?.id).toBe(QUESTION);

    const retrying: ChatLive = { question: null, answer: placeholderAnswerOf(ANSWER, AT, undefined), started: false, failure: null, pending: null };
    const quietRetry = await runChatTurn({ place: PLACE, live: retrying, open: () => Promise.reject(new DOMException('Stopped', 'AbortError')), signal: before.signal, onChange: () => undefined });
    expect(quietRetry.live).toMatchObject({ answer: null, pending: null, failure: null });

    const quiet = new AbortController();
    const closed = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () =>
        Promise.resolve(
          (async function* () {
            yield* streamOf([START, { type: 'delta', text: 'O' }]);
            quiet.abort();
          })(),
        ),
      signal: quiet.signal,
      onChange: () => undefined,
    });
    expect(closed.kind).toBe('stopped');
    expect(closed.live.answer?.markdown).toBe('O');
  });

  it('[web-api:chat-web-turn] the refusal stores the question and the messageId for the resend, and context_not_found removes the item from the index', async () => {
    const policy = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () => Promise.reject(new ApiError({ kind: 'conflict', status: 409, traceId: TRACE, reason: 'ai_policy_local_only' })),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(policy.kind).toBe('refused');
    expect(policy.live).toMatchObject({ answer: null, failure: { kind: 'policy' }, pending: PENDING });
    expect(policy.live.question?.id).toBe(QUESTION);

    const missing = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () => Promise.reject(new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['context', 0], code: 'context_not_found' }] })),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(missing.live.pending).toEqual({ ...PENDING, context: [PENDING.context[1]] });
    expect(missing.live.question?.context).toEqual([PENDING.context[1]]);
    expect(missing.live.failure).toEqual({ kind: 'retry', reason: 'unexpected' });

    const retrying: ChatLive = { question: null, answer: placeholderAnswerOf(ANSWER, AT, undefined), started: false, failure: null, pending: null };
    const notFound = await runChatTurn({ place: PLACE,
      live: retrying,
      open: () => Promise.reject(new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['context', 0], code: 'context_not_found' }] })),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(notFound.live).toMatchObject({ question: null, pending: null, failure: { kind: 'retry', reason: 'unexpected' } });
    const nothing = await runChatTurn({ place: PLACE,
      live: retrying,
      open: () => Promise.reject(new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['answerId'], code: 'nothing_to_retry' }] })),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(nothing).toMatchObject({ kind: 'refused', refusal: { outcome: 'reload' }, live: { failure: null, answer: null } });

    const hidden = await runChatTurn({ place: PLACE,
      live: { ...sending(), question: null },
      open: () => Promise.reject(new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['context', 1], code: 'context_not_found' }] })),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(hidden.live).toMatchObject({ question: null, pending: { context: [PENDING.context[0]] } });
  });

  it('[web-api:chat-web-turn] the cut in the middle becomes retry/network; without the start, the question stays stored for the resend', async () => {
    const afterStart = await runChatTurn({ place: PLACE,
      live: sending(),
      open: () => Promise.resolve(streamOf([START, { type: 'delta', text: 'O' }], new TypeError('network'))),
      signal: new AbortController().signal,
      onChange: () => undefined,
    });
    expect(afterStart.kind).toBe('cut');
    expect(afterStart.live).toMatchObject({ answer: null, failure: { kind: 'retry', reason: 'network' }, pending: null });

    const beforeStart = await runChatTurn({ place: PLACE, live: sending(), open: () => Promise.resolve(streamOf([])), signal: new AbortController().signal, onChange: () => undefined });
    expect(beforeStart.kind).toBe('cut');
    expect(beforeStart.live).toMatchObject({ answer: null, failure: { kind: 'retry', reason: 'network' }, pending: PENDING });
  });
});

describe('[web-api:chat-web-turn] the end of the turn', () => {
  const started = (): ChatLive => applyChatEvent(sending(), START, PLACE);
  const DONE_LIVE = applyChatEvent(started(), { type: 'done', message: DONE_OUTPUT }, PLACE);

  it('[web-api:chat-web-turn] done writes the final question and reply to the cache, releases the live state and re-reads the catalog', () => {
    const plan = settlementOf({ kind: 'done', live: DONE_LIVE });
    expect(plan.final).toEqual(liveMessagesOf(DONE_LIVE));
    expect(plan.final?.[1]).toMatchObject({ id: ANSWER, status: 'done', markdown: 'The deadline is Friday.' });
    expect(plan).toMatchObject({ live: null, rereadProviders: true, contextGone: false, session: false });
  });

  it('[web-api:chat-web-turn] failed writes the reply and keeps only the live failure, for the footer', () => {
    const failure = { kind: 'retry', reason: 'provider' } as const;
    const live: ChatLive = { ...DONE_LIVE, failure };
    const plan = settlementOf({ kind: 'failed', live });
    expect(plan.final).toEqual(liveMessagesOf(live));
    expect(plan.live).toEqual({ question: null, answer: null, started: false, failure, pending: null });
  });

  it('[web-api:chat-web-turn] stopping after the start writes what arrived and releases; stopping before the start keeps the question stored', () => {
    const after = settlementOf({ kind: 'stopped', live: { ...started(), answer: stoppedAnswerOf(started().answer ?? placeholderAnswerOf(ANSWER, AT, undefined)) } });
    expect(after.final?.[1]).toMatchObject({ id: ANSWER, status: 'stopped' });
    expect(after.live).toBeNull();

    const early: ChatLive = { ...sending(), answer: null, failure: { kind: 'retry', reason: 'interrupted' } };
    const before = settlementOf({ kind: 'stopped', live: early });
    expect(before.final).toBeNull();
    expect(before.live).toBe(early);
  });

  it('[web-api:chat-web-turn] the cut and the refusal write nothing: the question stays stored; context_not_found warns; the session goes out; reload only re-reads', () => {
    const cut: ChatLive = { ...sending(), answer: null, failure: { kind: 'retry', reason: 'network' } };
    expect(settlementOf({ kind: 'cut', live: cut })).toEqual({ final: null, live: cut, rereadProviders: false, contextGone: false, session: false });

    const refused: ChatLive = { ...sending(), answer: null, failure: { kind: 'retry', reason: 'unexpected' } };
    const error = new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: [] });
    const missing = settlementOf({ kind: 'refused', live: refused, error, refusal: { outcome: 'failure', failure: { kind: 'retry', reason: 'unexpected' }, contextIndex: 0 } });
    expect(missing).toMatchObject({ final: null, live: refused, contextGone: true, session: false });
    expect(settlementOf({ kind: 'refused', live: refused, error, refusal: { outcome: 'failure', failure: { kind: 'policy' } } }).contextGone).toBe(false);
    expect(settlementOf({ kind: 'refused', live: refused, error, refusal: { outcome: 'session' } })).toMatchObject({ live: null, session: true });
    expect(settlementOf({ kind: 'refused', live: refused, error, refusal: { outcome: 'reload' } })).toMatchObject({ final: null, live: null, session: false });
  });
});

describe('[web-api:e2e-finding-stop-returns-to-responding] the stopped reply does not go back to "Responding…"', () => {
  const started = (): ChatLive => applyChatEvent(sending(), START, PLACE);
  const stopped = (live: ChatLive): ChatTurnOutcome => ({ kind: 'stopped', live: { ...live, answer: stoppedAnswerOf(live.answer ?? placeholderAnswerOf(ANSWER, AT, undefined)), failure: null, pending: null } });
  const reading = (status: 'streaming' | 'stopped' | null): ConversationRead => ({
    conversation: {
      id: CONVERSATION,
      title: 'Chat',
      messages: status === null ? [] : [{ id: ANSWER, role: 'assistant', markdown: '', createdAt: AT, status }],
    },
    selection: null,
    earlierCursor: null,
    failures: {},
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] only the stopped reply after the start waits for the server to write the end', () => {
    expect(stoppedAnswerIdOf(stopped(started()))).toBe(ANSWER);
    const early: ChatLive = { ...sending(), answer: null, failure: { kind: 'retry', reason: 'interrupted' } };
    expect(stoppedAnswerIdOf({ kind: 'stopped', live: early })).toBeNull();
    expect(stoppedAnswerIdOf({ kind: 'stopped', live: { ...started(), answer: null } })).toBeNull();
    expect(stoppedAnswerIdOf({ kind: 'done', live: applyChatEvent(started(), { type: 'done', message: DONE_OUTPUT }, PLACE) })).toBeNull();
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] re-reads while the server still shows the reply as streaming, and confirms when it stops being so', async () => {
    const answers = [reading('streaming'), reading('streaming'), reading('stopped')];
    const waits: number[] = [];
    const confirmed = await rereadUntilStopped(
      () => Promise.resolve(answers.shift() ?? null),
      ANSWER,
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      () => true,
    );
    expect(confirmed).toBe(true);
    expect(answers).toHaveLength(0);
    expect(waits).toEqual([STOPPED_REREAD_MS, STOPPED_REREAD_MS]);
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] the conversation without the reply already counts as confirmed, and a server that does not write the end in time gives up', async () => {
    const wait = () => Promise.resolve();
    expect(await rereadUntilStopped(() => Promise.resolve(reading(null)), ANSWER, wait, () => true)).toBe(true);
    expect(await rereadUntilStopped(() => Promise.resolve(null), ANSWER, wait, () => true)).toBe(true);
    let reads = 0;
    const never = await rereadUntilStopped(
      () => {
        reads += 1;
        return Promise.resolve(reading('streaming'));
      },
      ANSWER,
      wait,
      () => true,
    );
    expect(never).toBe(false);
    expect(reads).toBe(STOPPED_REREAD_ATTEMPTS);
  });

  it('[web-api:e2e-finding-stop-returns-to-responding] a read that fails, or a new turn in the conversation, end the wait without re-reading', async () => {
    const wait = () => Promise.resolve();
    let reads = 0;
    expect(
      await rereadUntilStopped(
        () => {
          reads += 1;
          return Promise.reject(new Error('network'));
        },
        ANSWER,
        wait,
        () => true,
      ),
    ).toBe(false);
    expect(reads).toBe(1);
    expect(await rereadUntilStopped(() => Promise.resolve(reading('streaming')), ANSWER, wait, () => false)).toBe(false);
    const alive = [true, false];
    let seen = 0;
    expect(
      await rereadUntilStopped(
        () => {
          seen += 1;
          return Promise.resolve(reading('streaming'));
        },
        ANSWER,
        wait,
        () => alive.shift() ?? false,
      ),
    ).toBe(false);
    expect(seen).toBe(1);
  });
});

describe('[web-api:chat-proposal-contract] the propose query, live', () => {
  it('[web-api:chat-proposal-contract] the tool event of propose_tasks comes in as the propose pill, swapped in place when it ends', () => {
    let live = applyChatEvent(applyChatEvent(sending(), START, PLACE), { type: 'tool', call: { id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'running', resultCount: null } }, PLACE);
    live = applyChatEvent(live, { type: 'tool', call: { id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 } }, PLACE);
    expect(live.answer?.toolCalls).toEqual([{ id: 'p1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 }]);
  });
});
