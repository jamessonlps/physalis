import type { FilterGroup } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it } from 'vitest';

import { queryKeys } from '../../api/query-keys/index';
import { ApiError } from '../../api/core/errors';
import { createAppQueryClient } from '../query-client';
import type { AiReply } from '../../api/workflows/ai-actions';
import {
  discardListFilter,
  discardTaskAi,
  filterAiOf,
  generateListFilter,
  generateTaskDescription,
  generateTaskSubtasks,
  getAiActionsState,
  resetAiActions,
  subscribeAiActions,
  taskAiOf,
  watchAiSession,
} from './ai-actions-store';

const WS = 'ws-1';
const OTHER_WS = 'ws-2';
const TASK = 'task-1';
const LIST = 'list-1';
const FILTER: FilterGroup = { kind: 'group', id: 'g1', combinator: 'and', children: [{ kind: 'condition', id: 'c1', field: 'priority', operator: 'in', value: ['urgent'] }] };

function deferred<T>() {
  let resolve: (value: AiReply<T>) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<AiReply<T>>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const seen: { signal: AbortSignal | null } = { signal: null };
  const request = (signal: AbortSignal) => {
    seen.signal = signal;
    return promise;
  };
  return { request, resolve, reject, seen };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const description = (ws = WS, task = TASK) => taskAiOf(getAiActionsState(), ws, task).description;
const subtasks = (ws = WS, task = TASK) => taskAiOf(getAiActionsState(), ws, task).subtasks;
const filter = (ws = WS, list = LIST) => filterAiOf(getAiActionsState(), ws, list);

beforeEach(() => {
  resetAiActions();
});

describe('[web-api:ai-app-state] the state of the AI actions in API mode', () => {
  it('[web-api:ai-app-state] generating marks `generating`, the ready result brings the `basis` already as phrases, and the state survives whoever stopped subscribing (closing the panel)', async () => {
    const run = deferred<string>();
    let notified = 0;
    const unsubscribe = subscribeAiActions(() => {
      notified += 1;
    });

    generateTaskDescription(WS, TASK, run.request);
    expect(description()).toEqual({ status: 'generating' });
    expect(subtasks()).toEqual({ status: 'idle' });
    unsubscribe();
    run.resolve({ kind: 'ready', result: '## Text', basis: ['the title', '3 subtasks'] });
    await flush();

    expect(description()).toEqual({ status: 'ready', result: '## Text', basis: ['the title', '3 subtasks'] });
    expect(notified).toBe(1);
    expect(taskAiOf(getAiActionsState(), WS, TASK).description.status).toBe('ready');
  });

  it('[web-api:ai-app-state] discarding aborts the request in flight, goes back to `idle`, and the late response writes nothing', async () => {
    const run = deferred<string[]>();
    generateTaskSubtasks(WS, TASK, run.request);
    expect(run.seen.signal?.aborted).toBe(false);

    discardTaskAi(WS, TASK, 'subtasks');
    expect(run.seen.signal?.aborted).toBe(true);
    expect(subtasks()).toEqual({ status: 'idle' });
    run.resolve({ kind: 'ready', result: ['Too late'], basis: [] });
    await flush();

    expect(subtasks()).toEqual({ status: 'idle' });
  });

  it('[web-api:ai-app-state] discarding the ready result goes back to `idle`, and discarding the description does not touch the subtasks', async () => {
    const d = deferred<string>();
    const s = deferred<string[]>();
    generateTaskDescription(WS, TASK, d.request);
    generateTaskSubtasks(WS, TASK, s.request);
    d.resolve({ kind: 'ready', result: 'x', basis: [] });
    s.resolve({ kind: 'ready', result: ['y'], basis: [] });
    await flush();

    discardTaskAi(WS, TASK, 'description');

    expect(description()).toEqual({ status: 'idle' });
    expect(subtasks()).toMatchObject({ status: 'ready', result: ['y'] });
  });

  it('[web-api:ai-app-state] generating again replaces the earlier one: the first request is aborted and its response is ignored', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    generateTaskDescription(WS, TASK, first.request);
    generateTaskDescription(WS, TASK, second.request);

    expect(first.seen.signal?.aborted).toBe(true);
    expect(second.seen.signal?.aborted).toBe(false);
    second.resolve({ kind: 'ready', result: 'second', basis: ['the title'] });
    first.resolve({ kind: 'ready', result: 'first', basis: [] });
    await flush();

    expect(description()).toEqual({ status: 'ready', result: 'second', basis: ['the title'] });
  });

  it('[web-api:ai-app-state] a failure becomes `error` with the phrase (the cause’s), and an empty result becomes `error` with the empty text', async () => {
    const failing = deferred<string>();
    const empty = deferred<string[]>();
    generateTaskDescription(WS, TASK, failing.request);
    generateTaskSubtasks(WS, TASK, empty.request);

    failing.reject(new ApiError({ kind: 'conflict', status: 409, traceId: null, reason: 'ai_daily_limit' }));
    empty.resolve({ kind: 'empty', message: "Brain didn't find new subtasks beyond the existing ones." });
    await flush();

    expect(description()).toEqual({
      status: 'error',
      message: "Today's AI spending limit was reached. The description wasn't written and nothing was changed. Check the limit in Settings > AI.",
    });
    expect(subtasks()).toEqual({ status: 'error', message: "Brain didn't find new subtasks beyond the existing ones." });
    const network = deferred<string>();
    generateTaskDescription(WS, 'task-2', network.request);
    network.reject(new TypeError('Failed to fetch'));
    await flush();
    expect(description(WS, 'task-2')).toEqual({ status: 'error', message: "Brain didn't respond. The description wasn't written and nothing was changed. Try again." });
  });

  it('[web-api:ai-app-state] the "generation finished" notice (to re-read the day’s spending) comes with the result and with the failure, but not with the discard or with a replaced request', async () => {
    const settled: string[] = [];
    const ok = deferred<string>();
    const bad = deferred<string>();
    const dropped = deferred<string[]>();
    const replaced = deferred<string>();
    const replacement = deferred<string>();

    generateTaskDescription(WS, 'a', ok.request, () => settled.push('done'));
    generateTaskDescription(WS, 'b', bad.request, () => settled.push('failure'));
    generateTaskSubtasks(WS, 'c', dropped.request, () => settled.push('discarded'));
    generateTaskDescription(WS, 'd', replaced.request, () => settled.push('replaced'));
    discardTaskAi(WS, 'c', 'subtasks');
    generateTaskDescription(WS, 'd', replacement.request, () => settled.push('replacement'));
    ok.resolve({ kind: 'ready', result: 'x', basis: [] });
    bad.reject(new Error('x'));
    dropped.reject(new DOMException('Aborted', 'AbortError'));
    replaced.reject(new DOMException('Aborted', 'AbortError'));
    replacement.resolve({ kind: 'ready', result: 'y', basis: [] });
    await flush();

    expect(settled.sort()).toEqual(['done', 'failure', 'replacement']);
  });

  it('[web-api:ai-app-state] the state is per workspace and per task: another task or another workspace neither sees nor receives the result', async () => {
    const run = deferred<string>();
    generateTaskDescription(WS, TASK, run.request);
    run.resolve({ kind: 'ready', result: "only this one's", basis: [] });
    await flush();

    expect(description(WS, TASK)).toMatchObject({ status: 'ready' });
    expect(description(WS, 'another')).toEqual({ status: 'idle' });
    expect(description(OTHER_WS, TASK)).toEqual({ status: 'idle' });
  });

  it('[web-api:ai-app-state] the filter keeps the phrase with the result, discarding aborts it and clears the phrase, and generating again replaces the phrase', async () => {
    const first = deferred<FilterGroup>();
    generateListFilter(WS, LIST, 'urgent with no assignee', first.request);
    expect(filter()).toEqual({ run: { status: 'generating' }, phrase: 'urgent with no assignee' });
    first.resolve({ kind: 'ready', result: FILTER, basis: ["this list's fields"] });
    await flush();
    expect(filter()).toEqual({ run: { status: 'ready', result: FILTER, basis: ["this list's fields"] }, phrase: 'urgent with no assignee' });

    const second = deferred<FilterGroup>();
    generateListFilter(WS, LIST, 'overdue bugs', second.request);
    expect(filter().phrase).toBe('overdue bugs');
    discardListFilter(WS, LIST);
    expect(second.seen.signal?.aborted).toBe(true);
    expect(filter()).toEqual({ run: { status: 'idle' }, phrase: '' });
    second.resolve({ kind: 'ready', result: FILTER, basis: [] });
    await flush();
    expect(filter().run.status).toBe('idle');

    const none = deferred<FilterGroup>();
    generateListFilter(WS, LIST, 'asdf', none.request);
    none.resolve({ kind: 'empty', message: "Brain didn't understand the filter." });
    await flush();
    expect(filter()).toEqual({ run: { status: 'error', message: "Brain didn't understand the filter." }, phrase: 'asdf' });
  });

  it('[web-api:ai-app-state] resetting (leaving the app) aborts everything in flight and clears the state', () => {
    const a = deferred<string>();
    const b = deferred<FilterGroup>();
    generateTaskDescription(WS, TASK, a.request);
    generateListFilter(WS, LIST, 'x', b.request);

    resetAiActions();

    expect([a.seen.signal?.aborted, b.seen.signal?.aborted]).toEqual([true, true]);
    expect(description()).toEqual({ status: 'idle' });
    expect(filter()).toEqual({ run: { status: 'idle' }, phrase: '' });
  });

  describe('the end of the session resets the state', () => {
    const USERS = { u1: '3f1c1d4e-52b0-4b1a-9d0e-0a6f6f3a1b01', u2: '3f1c1d4e-52b0-4b1a-9d0e-0a6f6f3a1b02' };
    const me = (id: keyof typeof USERS) => ({
      user: { id: USERS[id], email: `${id}@example.test`, timezone: 'America/Sao_Paulo', locale: 'en' },
      workspaces: [],
    });

    function started() {
      const queryClient = new QueryClient();
      watchAiSession(queryClient);
      const run = deferred<string>();
      generateTaskDescription(WS, TASK, run.request);
      return { queryClient, run };
    }

    it('[web-api:ai-app-state] signing out (the session’s cache is cleared) aborts the generation in flight and clears the state', () => {
      const { queryClient, run } = started();
      queryClient.setQueryData(queryKeys.me, me('u1'));
      generateTaskDescription(WS, 'task-2', deferred<string>().request);
      expect(description(WS, 'task-2')).toEqual({ status: 'generating' });

      queryClient.removeQueries();

      expect(run.seen.signal?.aborted).toBe(true);
      expect(description()).toEqual({ status: 'idle' });
      expect(description(WS, 'task-2')).toEqual({ status: 'idle' });
    });

    it('[web-api:ai-app-state] another person in the same browser session does not see the previous person’s preview, and the same person keeps it', async () => {
      const { queryClient, run } = started();
      queryClient.setQueryData(queryKeys.me, me('u1'));
      run.resolve({ kind: 'ready', result: 'Preview text', basis: [] });
      await flush();
      expect(description().status).toBe('ready');

      queryClient.setQueryData(queryKeys.me, me('u1'));
      expect(description().status).toBe('ready');

      queryClient.setQueryData(queryKeys.me, me('u2'));
      expect(description()).toEqual({ status: 'idle' });
    });

    async function withPreviewOfFirstPerson() {
      const queryClient = new QueryClient();
      queryClient.setQueryData(queryKeys.me, me('u1'));
      watchAiSession(queryClient);
      const run = deferred<string>();
      generateTaskDescription(WS, TASK, run.request);
      run.resolve({ kind: 'ready', result: 'Preview of the first person', basis: [] });
      await flush();
      expect(description().status).toBe('ready');
      return queryClient;
    }

    it('[web-api:ai-app-person-from-cache] with `me` already in the cache before `watchAiSession`, a direct switch of person (with no cache removed first) clears the previews', async () => {
      const queryClient = await withPreviewOfFirstPerson();

      queryClient.setQueryData(queryKeys.me, me('u2'));

      expect(description()).toEqual({ status: 'idle' });
    });

    it('[web-api:ai-app-person-from-cache] with `me` already in the cache before `watchAiSession`, the same person re-read does not clear the previews', async () => {
      const queryClient = await withPreviewOfFirstPerson();

      queryClient.setQueryData(queryKeys.me, me('u1'));
      queryClient.setQueryData(queryKeys.me, me('u1'));

      expect(description().status).toBe('ready');
    });

    describe('the 401 of an AI action', () => {
      const unauthenticated = () => new ApiError({ kind: 'unauthenticated', status: 401, traceId: null });

      function app(withSession: boolean) {
        const navigated: string[] = [];
        const queryClient = createAppQueryClient((route) => {
          navigated.push(route);
        }, () => undefined);
        if (withSession) queryClient.setQueryData(queryKeys.me, me('u1'));
        watchAiSession(queryClient);
        return { queryClient, navigated };
      }

      it('[web-api:ai-app-session-expired] leads to the expired session as the mutations do, clears the cache and discards the preview (the ready one and the failed one), in all three actions', async () => {
        const { queryClient, navigated } = app(true);
        const ready = deferred<string>();
        generateTaskDescription(WS, 'task-2', ready.request);
        ready.resolve({ kind: 'ready', result: 'Preview ready', basis: [] });
        await flush();
        expect(description(WS, 'task-2').status).toBe('ready');

        const failing = deferred<string>();
        generateTaskDescription(WS, TASK, failing.request);
        failing.reject(unauthenticated());
        await flush();

        expect(navigated).toEqual(['/state/session-expired']);
        expect(queryClient.getQueryData(queryKeys.me)).toBeUndefined();
        expect(description()).toEqual({ status: 'idle' });
        expect(description(WS, 'task-2')).toEqual({ status: 'idle' });

        queryClient.clear();
      });

      it('[web-api:ai-app-session-expired] the subtasks and the filter from a phrase have the same destination', async () => {
        const subtasksApp = app(true);
        const subtasksRun = deferred<string[]>();
        generateTaskSubtasks(WS, TASK, subtasksRun.request);
        subtasksRun.reject(unauthenticated());
        await flush();
        expect(subtasksApp.navigated).toEqual(['/state/session-expired']);
        expect(subtasks()).toEqual({ status: 'idle' });
        subtasksApp.queryClient.clear();

        const filterApp = app(true);
        const filterRun = deferred<FilterGroup>();
        generateListFilter(WS, LIST, 'urgent', filterRun.request);
        filterRun.reject(unauthenticated());
        await flush();
        expect(filterApp.navigated).toEqual(['/state/session-expired']);
        expect(filter()).toEqual({ run: { status: 'idle' }, phrase: '' });
        filterApp.queryClient.clear();
      });

      it('[web-api:ai-app-session-expired] with no known session the destination is "Sign in" (the same as the mutations) and the generation does not keep error text', async () => {
        const { queryClient, navigated } = app(false);
        const run = deferred<string>();
        generateTaskDescription(WS, TASK, run.request);

        run.reject(unauthenticated());
        await flush();

        expect(navigated).toEqual(['/sign-in']);
        expect(description()).toEqual({ status: 'idle' });
        queryClient.clear();
      });

      it('[web-api:ai-app-session-expired] 502, conflict, network and the other errors go on with the earlier text, without navigating or clearing the cache', async () => {
        const { queryClient, navigated } = app(true);
        const cases: [ApiError | TypeError, string][] = [
          [new ApiError({ kind: 'rejected', status: 502, traceId: null, aiFailure: 'invalid_output' }), "Brain answered in a format that couldn't be used. The description wasn't written and nothing was changed. Try again."],
          [new ApiError({ kind: 'conflict', status: 409, traceId: null, reason: 'ai_daily_limit' }), "Today's AI spending limit was reached. The description wasn't written and nothing was changed. Check the limit in Settings > AI."],
          [new ApiError({ kind: 'forbidden', status: 403, traceId: null }), "Brain didn't respond. The description wasn't written and nothing was changed. Try again."],
          [new TypeError('Failed to fetch'), "Brain didn't respond. The description wasn't written and nothing was changed. Try again."],
        ];
        for (const [error, message] of cases) {
          const run = deferred<string>();
          generateTaskDescription(WS, TASK, run.request);
          run.reject(error);
          await flush();
          expect(description(), message).toEqual({ status: 'error', message });
        }

        expect(navigated).toEqual([]);
        expect(queryClient.getQueryData(queryKeys.me)).toEqual(me('u1'));
        queryClient.clear();
      });
    });

    it('[web-api:ai-app-state] a query of something else leaving the cache does not reset it, and wiring twice on the same client does not duplicate the subscription', () => {
      const { queryClient } = started();
      watchAiSession(queryClient);
      queryClient.setQueryData(queryKeys.me, me('u1'));
      queryClient.setQueryData(['another'], 1);

      queryClient.removeQueries({ queryKey: ['another'] });

      expect(description()).toEqual({ status: 'generating' });
    });
  });
});
