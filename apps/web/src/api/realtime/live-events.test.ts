import { WorkspaceId } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createLiveEvents,
  createLiveInvalidation,
  createSseParser,
  keysAffectedByLiveChange,
  LIVE_COALESCE_MS,
  LIVE_IDLE_MS,
  liveBackoffMs,
  type LiveEventsOptions,
  type LiveScheduler,
} from './live-events';
import { githubKeys } from '../query-keys/github';
import { referenceKeys } from '../query-keys/item-references';
import { planKeys } from '../query-keys/plans';
import { queryKeys } from '../query-keys/index';

const WS = WorkspaceId.parse('7c9e6679-7425-40de-944b-e07fc1f90ae7');
const OTHER_WS = WorkspaceId.parse('3b241101-e2bb-4255-8caf-4136c566a962');
const ID = '00000000-0000-4000-8000-000000000001';

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const READY = frame('ready', { v: 1 });
const change = (kind: string, ws: string = WS) => frame('change', { v: 1, ws, kind, id: ID });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('[web-api:events-parser-sse] the SSE parser', () => {
  it('[web-api:events-parser-sse] chunks that cut the frame in the middle of the name, the value and the terminator give the same message', () => {
    const parser = createSseParser();

    expect(parser.push('event: cha')).toEqual([]);
    expect(parser.push('nge\nda')).toEqual([]);
    expect(parser.push('ta: {"a":')).toEqual([]);
    expect(parser.push('1}\n')).toEqual([]);
    expect(parser.push('\n')).toEqual([{ event: 'change', data: '{"a":1}' }]);
    const bytes = createSseParser();
    const messages = Array.from('event: ready\ndata: {"v":1}\n\n').flatMap((char) => bytes.push(char));
    expect(messages).toEqual([{ event: 'ready', data: '{"v":1}' }]);
  });

  it('[web-api:events-parser-sse] CRLF, a lone CR, and CRLF cut between two chunks each end the line only once', () => {
    expect(createSseParser().push('event: ready\r\ndata: {"v":1}\r\n\r\n')).toEqual([{ event: 'ready', data: '{"v":1}' }]);
    const split = createSseParser();
    expect(split.push('data: a\r')).toEqual([]);
    expect(split.push('\ndata: b\r\n\r')).toEqual([]);
    expect(split.push('\n')).toEqual([{ event: 'message', data: 'a\nb' }]);
    const lone = createSseParser();
    expect(lone.push('data: c\r')).toEqual([]);
    expect(lone.push('\r')).toEqual([]);
    expect(lone.push('data: d\n\n')).toEqual([
      { event: 'message', data: 'c' },
      { event: 'message', data: 'd' },
    ]);
    expect(createSseParser().push('event: ready\rdata: 1\r\rdata: 2\r\n\r\n')).toEqual([
      { event: 'ready', data: '1' },
      { event: 'message', data: '2' },
    ]);
  });

  it('[web-api:events-parser-sse] comments (the ping included) and unknown fields are ignored, and data over several lines becomes one line with a newline', () => {
    const parser = createSseParser();

    expect(parser.push(': ping\n\n')).toEqual([]);
    expect(parser.push(': a comment\nevent: change\nid: 9\nretry: 5\nfoo: bar\ndata: line 1\n: in the middle\ndata: line 2\n\n')).toEqual([
      { event: 'change', data: 'line 1\nline 2' },
    ]);
  });

  it('[web-api:events-parser-sse] with no space after the colon only the first space drops; a field with no value and no colon; a missing event is message; a blank line with no data closes nothing', () => {
    const parser = createSseParser();

    expect(parser.push('data:x\n\ndata:  two\n\ndata\n\n')).toEqual([
      { event: 'message', data: 'x' },
      { event: 'message', data: ' two' },
      { event: 'message', data: '' },
    ]);
    expect(parser.push('event: lost\n\ndata: y\n\n')).toEqual([{ event: 'message', data: 'y' }]);
    expect(parser.push('\n\n')).toEqual([]);
  });

  it('[web-api:events-parser-sse] several messages in a single chunk, with the start of the next one kept for the next chunk', () => {
    const parser = createSseParser();

    expect(parser.push(`${READY}${change('activity')}event: resy`)).toEqual([
      { event: 'ready', data: '{"v":1}' },
      { event: 'change', data: JSON.stringify({ v: 1, ws: WS, kind: 'activity', id: ID }) },
    ]);
    expect(parser.push('nc\ndata: {"v":1}\n\n')).toEqual([{ event: 'resync', data: '{"v":1}' }]);
  });
});

function liveStream(signal: AbortSignal | null | undefined) {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (created) => {
      controller = created;
    },
  });
  signal?.addEventListener('abort', () => {
    controller?.error(new DOMException('aborted', 'AbortError'));
  });
  return {
    response: new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    push: (text: string) => {
      controller?.enqueue(encoder.encode(text));
    },
    end: () => {
      controller?.close();
    },
    fail: () => {
      controller?.error(new TypeError('network dropped'));
    },
  };
}

type Step = (init: RequestInit | undefined) => Response | Promise<Response>;

function scriptedFetch(steps: Step[]) {
  const calls: RequestInit[] = [];
  const doFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push(init ?? {});
    const step = steps.shift();
    if (step === undefined) return Promise.reject(new TypeError('no step'));
    return Promise.resolve(step(init));
  });
  return { doFetch, calls };
}

const networkDown: Step = () => {
  throw new TypeError('no network');
};
const status = (code: number, headers: Record<string, string> = {}): Step => () => new Response(null, { status: code, headers });

function setup(steps: Step[], overrides: Partial<LiveEventsOptions> = {}) {
  const events: unknown[] = [];
  const onUnauthenticated = vi.fn();
  const log = vi.fn();
  const { doFetch, calls } = scriptedFetch(steps);
  const client = createLiveEvents({
    onEvent: (event) => events.push(event),
    onUnauthenticated,
    fetch: doFetch,
    random: () => 0.5,
    log,
    ...overrides,
  });
  return { client, events, onUnauthenticated, log, doFetch, calls };
}

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('[web-api:events-reconnection] the stream client', () => {
  it('[web-api:events-reconnection] opens /api/events with the same-origin cookie and delivers each valid event in order; a frame outside the contract is ignored', async () => {
    const stream = liveStream(undefined);
    const { client, events, doFetch, calls } = setup([() => stream.response]);

    client.start();
    await tick(0);
    stream.push(`${READY}${frame('change', { v: 1, ws: WS, kind: 'plan', id: ID })}${frame('unknown', { v: 1 })}${frame('change', { v: 1 })}event: ready\ndata: not json\n\ndata: 1\n\n`);
    stream.push(`: ping\n\n${frame('bye', { v: 1, reason: 'server_closing' })}`);
    await tick(0);

    expect(doFetch).toHaveBeenCalledWith('/api/events', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'text/event-stream' } }));
    expect(calls).toHaveLength(1);
    expect(events).toEqual([
      { type: 'ready', v: 1 },
      { type: 'change', v: 1, ws: WS, kind: 'plan', id: ID },
      { type: 'bye', v: 1, reason: 'server_closing' },
    ]);
    client.stop();
  });

  it('[web-api:events-reconnection] network down and 5xx retry quietly with 1 s, 2 s, 4 s (±20% jitter), and the ready resets the scale', async () => {
    const stream = liveStream(undefined);
    const { client, doFetch, onUnauthenticated, log } = setup([networkDown, status(503), status(500), () => stream.response, status(502), status(200)]);

    client.start();
    await tick(0);
    expect(doFetch).toHaveBeenCalledTimes(1);
    await tick(999);
    expect(doFetch).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(2);
    await tick(1999);
    expect(doFetch).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(3);
    await tick(3999);
    expect(doFetch).toHaveBeenCalledTimes(3);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(4);

    stream.push(READY);
    stream.end();
    await tick(0);
    await tick(999);
    expect(doFetch).toHaveBeenCalledTimes(4);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(5);
    await tick(2000);
    expect(doFetch).toHaveBeenCalledTimes(6);
    expect(onUnauthenticated).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    client.stop();
  });

  it('[web-api:events-reconnection] the jitter stays between 80% and 120% and the scale is capped at 30 s', () => {
    expect(liveBackoffMs(0, () => 0)).toBe(800);
    expect(liveBackoffMs(0, () => 0.5)).toBe(1000);
    expect(liveBackoffMs(0, () => 1)).toBe(1200);
    expect([0, 1, 2, 3, 4, 5].map((attempt) => liveBackoffMs(attempt, () => 0.5))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000]);
    expect(liveBackoffMs(9, () => 0.5)).toBe(30_000);
    expect(liveBackoffMs(9, () => 1)).toBe(36_000);
  });

  it('[web-api:events-reconnection] 429 waits the longer of the Retry-After and the backoff, in seconds or as an HTTP date', async () => {
    const now = new Date('2026-11-19T12:00:00.000Z');
    const { client, doFetch } = setup([status(429, { 'Retry-After': '30' }), status(429, { 'Retry-After': '1' }), status(429, { 'Retry-After': 'Thu, 19 Nov 2026 12:00:20 GMT' }), status(429), status(200)], {
      now: () => now,
    });

    client.start();
    await tick(0);
    await tick(29_999);
    expect(doFetch).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(2);
    await tick(1999);
    expect(doFetch).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(3);
    await tick(19_999);
    expect(doFetch).toHaveBeenCalledTimes(3);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(4);
    await tick(7999);
    expect(doFetch).toHaveBeenCalledTimes(4);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(5);
    client.stop();
  });

  it('[web-api:events-reconnection] 401 calls onUnauthenticated once, stops and never reconnects', async () => {
    const { client, doFetch, onUnauthenticated, log } = setup([status(401), status(200)]);

    client.start();
    await tick(0);
    await tick(300_000);

    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    expect(doFetch).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[web-api:events-reconnection] 403 and 404 stop with a log of only the status, without reconnecting and without calling onUnauthenticated', async () => {
    for (const code of [403, 404]) {
      const { client, doFetch, onUnauthenticated, log } = setup([status(code), status(200)]);

      client.start();
      await tick(0);
      await tick(300_000);

      expect(doFetch).toHaveBeenCalledTimes(1);
      expect(onUnauthenticated).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.any(String), { status: code });
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it('[web-api:events-reconnection] 60 s with no bytes at all aborts and reconnects; any byte (even the ping) resets the clock', async () => {
    let first: ReturnType<typeof liveStream> | undefined;
    const signals: (AbortSignal | null | undefined)[] = [];
    const { client, doFetch, calls } = setup([
      (init) => {
        signals.push(init?.signal);
        first = liveStream(init?.signal);
        return first.response;
      },
      (init) => {
        signals.push(init?.signal);
        return liveStream(init?.signal).response;
      },
    ]);

    client.start();
    await tick(0);
    await tick(LIVE_IDLE_MS - 1);
    expect(signals[0]?.aborted).toBe(false);
    first?.push(': ping\n\n');
    await tick(0);
    await tick(LIVE_IDLE_MS - 1);
    expect(signals[0]?.aborted).toBe(false);
    expect(doFetch).toHaveBeenCalledTimes(1);

    await tick(1);
    expect(signals[0]?.aborted).toBe(true);
    await tick(999);
    expect(doFetch).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    client.stop();
  });

  it('[web-api:events-reconnection] a stream that ends, or breaks in the middle, reconnects; stop() aborts and never reconnects, even with the attempt waiting', async () => {
    const ended = liveStream(undefined);
    const broken = liveStream(undefined);
    const { client, doFetch } = setup([() => ended.response, () => broken.response, networkDown]);

    client.start();
    await tick(0);
    ended.end();
    await tick(1000);
    expect(doFetch).toHaveBeenCalledTimes(2);
    broken.push(READY);
    broken.fail();
    await tick(1000);
    expect(doFetch).toHaveBeenCalledTimes(3);

    client.stop();
    expect(vi.getTimerCount()).toBe(0);
    await tick(300_000);
    expect(doFetch).toHaveBeenCalledTimes(3);
    client.stop();
  });

  it('[web-api:events-reconnection] stop() with the stream open aborts it and cancels the 60 s clock; with the request still in flight, the response that arrives does not reconnect', async () => {
    const aborted: boolean[] = [];
    const open = setup([
      (init) => {
        init?.signal?.addEventListener('abort', () => aborted.push(true));
        return liveStream(init?.signal).response;
      },
    ]);
    open.client.start();
    await tick(0);
    open.client.stop();
    await tick(0);
    expect(aborted).toEqual([true]);
    expect(vi.getTimerCount()).toBe(0);
    await tick(300_000);
    expect(open.doFetch).toHaveBeenCalledTimes(1);

    const inFlight = setup([
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    ]);
    inFlight.client.start();
    await tick(0);
    inFlight.client.stop();
    await tick(300_000);
    expect(inFlight.doFetch).toHaveBeenCalledTimes(1);
  });

  it('[web-api:events-reconnection] a repeated start() does not open two streams, and start() after stop() opens again', async () => {
    const { client, doFetch } = setup([status(503), status(503), status(503)]);

    client.start();
    client.start();
    await tick(0);
    expect(doFetch).toHaveBeenCalledTimes(1);
    client.stop();
    client.start();
    await tick(0);
    expect(doFetch).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it('[web-api:events-reconnection] stop() followed by start() with the old request still in flight: the error of the old request reconnects nothing and opens no second stream', async () => {
    const { client, doFetch, events } = setup([
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
      (init) => {
        const second = liveStream(init?.signal);
        second.push(READY);
        return second.response;
      },
      networkDown,
    ]);

    client.start();
    await tick(0);
    client.stop();
    client.start();
    await tick(0);
    await tick(10_000);

    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(events).toEqual([{ type: 'ready', v: 1 }]);
    client.stop();
  });

  it('[web-api:events-reconnection] stop() followed by start() with the old read still in flight: the old read reconnects nothing, delivers no events and does not clear the new connection’s 60 s clock', async () => {
    const old = liveStream(undefined);
    const aborted: number[] = [];
    const { client, doFetch, events } = setup([
      () => old.response,
      (init) => {
        init?.signal?.addEventListener('abort', () => aborted.push(doFetch.mock.calls.length));
        const fresh = liveStream(init?.signal);
        fresh.push(READY);
        return fresh.response;
      },
      networkDown,
    ]);

    client.start();
    await tick(0);
    client.stop();
    client.start();
    await tick(0);
    expect(events).toEqual([{ type: 'ready', v: 1 }]);

    old.push(change('activity'));
    old.fail();
    await tick(10_000);
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(events).toEqual([{ type: 'ready', v: 1 }]);

    expect(aborted).toEqual([]);
    await tick(LIVE_IDLE_MS);
    expect(aborted).toEqual([2]);
    client.stop();
  });

  it('[web-api:events-reconnection] stop() followed by start() with the old 401 response still in flight: the new session is not ended', async () => {
    const late = Promise.withResolvers<Response>();
    const { client, onUnauthenticated, events } = setup([
      () => late.promise,
      (init) => {
        const fresh = liveStream(init?.signal);
        fresh.push(READY);
        return fresh.response;
      },
    ]);

    client.start();
    await tick(0);
    client.stop();
    client.start();
    await tick(0);
    late.resolve(new Response(null, { status: 401 }));
    await tick(300_000);

    expect(onUnauthenticated).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: 'ready', v: 1 }]);
    client.stop();
  });

  it('[web-api:events-reconnection] with no environment options, it uses the global fetch on /api/events, the browser’s clock and random, and the console for the log', async () => {
    const globalFetch = vi.fn((): Promise<Response> => Promise.resolve(new Response(null, { status: 403 })));
    vi.stubGlobal('fetch', globalFetch);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refused = createLiveEvents({ onEvent: () => {}, onUnauthenticated: () => {} });

    refused.start();
    await tick(0);

    expect(globalFetch).toHaveBeenCalledWith('/api/events', expect.objectContaining({ credentials: 'same-origin' }));
    expect(warn).toHaveBeenCalledWith('The event stream was refused and will not reconnect.', { status: 403 });

    globalFetch.mockImplementation(() => Promise.resolve(new Response(null, { status: 429 })));
    const limited = createLiveEvents({ onEvent: () => {}, onUnauthenticated: () => {}, baseUrl: '/another-base' });
    limited.start();
    await tick(0);
    expect(globalFetch).toHaveBeenLastCalledWith('/another-base/events', expect.anything());
    expect(random).toHaveBeenCalled();
    await tick(1000);
    expect(globalFetch).toHaveBeenCalledTimes(3);
    limited.stop();
  });
});

describe('[web-api:events-invalidation] what each notice invalidates', () => {
  const seed = (client: QueryClient) => {
    const keys = {
      hierarchy: queryKeys.hierarchy(WS),
      list: [...queryKeys.list(WS, 'l1'), 'tasks', { sort: 'x' }] as const,
      task: queryKeys.task(WS, 'TASK-1'),
      unread: queryKeys.unreadCount(WS),
      chat: queryKeys.chatConversations(WS),
      backup: queryKeys.backup(WS),
      aiProviders: queryKeys.aiProviders(WS),
      aiPolicies: queryKeys.aiPolicies(WS),
      connections: queryKeys.connections(WS),
      plansList: planKeys.list(WS, null),
      plansCount: planKeys.pendingCount(WS),
      otherWorkspace: queryKeys.hierarchy(OTHER_WS),
      otherNotifications: queryKeys.unreadCount(OTHER_WS),
      me: queryKeys.me,
    };
    for (const key of Object.values(keys)) client.setQueryData(key, 'datum');
    return keys;
  };
  const invalidated = (client: QueryClient, keys: Record<string, readonly unknown[]>) =>
    Object.entries(keys)
      .filter(([, key]) => client.getQueryState(key)?.isInvalidated === true)
      .map(([name]) => name)
      .sort();

  it('[web-api:events-invalidation] activity invalidates everything in the workspace except backup, ai (apart from the providers), connections and plans (a predicate on the key); another workspace and the session stay', async () => {
    const client = new QueryClient();
    const keys = seed(client);
    const invalidation = createLiveInvalidation(client);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    await tick(LIVE_COALESCE_MS);

    expect(invalidated(client, keys)).toEqual(['aiProviders', 'chat', 'hierarchy', 'list', 'task', 'unread']);
    expect(keysAffectedByLiveChange(WS, 'activity')).toHaveLength(1);
  });

  it('[web-api:ai-real-time] the activity notice (saving or removing a key, changing the model) invalidates the AI screen’s providers and the chat catalog, and neither the policies nor another workspace', async () => {
    const client = new QueryClient();
    const keys = { ...seed(client), chatProviders: queryKeys.chatProviders(WS), otherAiProviders: queryKeys.aiProviders(OTHER_WS) };
    client.setQueryData(keys.chatProviders, 'datum');
    client.setQueryData(keys.otherAiProviders, 'datum');
    const invalidation = createLiveInvalidation(client);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    await tick(LIVE_COALESCE_MS);

    const touched = invalidated(client, keys);
    expect(touched).toContain('aiProviders');
    expect(touched).toContain('chatProviders');
    expect(touched).not.toContain('aiPolicies');
    expect(touched).not.toContain('otherAiProviders');
    const quiet = new QueryClient();
    const quietKeys = seed(quiet);
    const other = createLiveInvalidation(quiet);
    other.handle({ type: 'change', v: 1, ws: WS, kind: 'notification', id: ID });
    other.handle({ type: 'change', v: 1, ws: WS, kind: 'plan', id: ID });
    await tick(LIVE_COALESCE_MS);
    expect(invalidated(quiet, quietKeys)).not.toContain('aiProviders');
  });

  it('[web-api:events-links-invalidation] [web:live-links-invalidates] links invalidates only the references of the workspace: the docs of a task and the references of a doc, and nothing else', async () => {
    const client = new QueryClient();
    const keys = {
      ...seed(client),
      taskDocs: referenceKeys.taskDocs(WS, 'TASK-1'),
      docReferences: referenceKeys.docReferences(WS, 'DOC-1'),
      otherReferences: referenceKeys.docReferences(OTHER_WS, 'DOC-1'),
      doc: queryKeys.doc(WS, 'DOC-1'),
    };
    for (const key of [keys.taskDocs, keys.docReferences, keys.otherReferences, keys.doc]) client.setQueryData(key, 'datum');
    const invalidation = createLiveInvalidation(client);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'links', id: ID });
    await tick(LIVE_COALESCE_MS);

    expect(invalidated(client, keys)).toEqual(['docReferences', 'taskDocs']);
    expect(keysAffectedByLiveChange(WS, 'links')).toEqual([{ queryKey: referenceKeys.all(WS) }]);
  });

  it('[web-api:events-github-invalidation] github invalidates only the GitHub of the workspace: the settings and the pull requests of the tasks, and nothing else', async () => {
    const client = new QueryClient();
    const keys = {
      ...seed(client),
      settings: githubKeys.settings(WS),
      pullRequests: githubKeys.taskPullRequests(WS, 'TASK-1'),
      otherPullRequests: githubKeys.taskPullRequests(OTHER_WS, 'TASK-1'),
      taskDocs: referenceKeys.taskDocs(WS, 'TASK-1'),
    };
    for (const key of [keys.settings, keys.pullRequests, keys.otherPullRequests, keys.taskDocs]) client.setQueryData(key, 'datum');
    const invalidation = createLiveInvalidation(client);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'github', id: ID });
    await tick(LIVE_COALESCE_MS);

    expect(invalidated(client, keys)).toEqual(['pullRequests', 'settings']);
    expect(keysAffectedByLiveChange(WS, 'github')).toEqual([{ queryKey: githubKeys.all(WS) }]);
  });

  it('[web:live-links-invalidates] activity still invalidates everything in the workspace, the references included, and the doc key (the collaboration save) does not touch them', async () => {
    const client = new QueryClient();
    const keys = { ...seed(client), taskDocs: referenceKeys.taskDocs(WS, 'TASK-1'), docReferences: referenceKeys.docReferences(WS, 'DOC-1'), doc: queryKeys.doc(WS, 'DOC-1') };
    for (const key of [keys.taskDocs, keys.docReferences, keys.doc]) client.setQueryData(key, 'datum');
    await client.invalidateQueries({ queryKey: queryKeys.doc(WS, 'DOC-1') });
    expect(invalidated(client, keys)).toEqual(['doc']);

    const other = new QueryClient();
    const otherKeys = { ...seed(other), taskDocs: referenceKeys.taskDocs(WS, 'TASK-1'), docReferences: referenceKeys.docReferences(WS, 'DOC-1') };
    other.setQueryData(otherKeys.taskDocs, 'datum');
    other.setQueryData(otherKeys.docReferences, 'datum');
    const invalidation = createLiveInvalidation(other);
    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    await tick(LIVE_COALESCE_MS);
    expect(invalidated(other, otherKeys)).toEqual(['aiProviders', 'chat', 'docReferences', 'hierarchy', 'list', 'task', 'taskDocs', 'unread']);
  });

  it('[web-api:events-invalidation] notification invalidates only the notifications (and the count under them), and plan only the plans', async () => {
    const client = new QueryClient();
    const keys = seed(client);
    const invalidation = createLiveInvalidation(client);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'notification', id: ID });
    await tick(LIVE_COALESCE_MS);
    expect(invalidated(client, keys)).toEqual(['unread']);

    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'plan', id: ID });
    await tick(LIVE_COALESCE_MS);
    expect(invalidated(client, keys)).toEqual(['plansCount', 'plansList', 'unread']);
    expect(keysAffectedByLiveChange(WS, 'notification')).toEqual([{ queryKey: queryKeys.notifications(WS) }]);
    expect(keysAffectedByLiveChange(WS, 'plan')).toEqual([{ queryKey: planKeys.all(WS) }]);
  });

  it('[web-api:events-invalidation] notices of the same workspace and type within 250 ms become a single invalidation, with cancelRefetch: false; another workspace or type is another one', async () => {
    const invalidateQueries = vi.fn(() => Promise.resolve());
    const invalidation = createLiveInvalidation({ invalidateQueries });

    for (let index = 0; index < 5; index += 1) invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    invalidation.handle({ type: 'change', v: 1, ws: OTHER_WS, kind: 'activity', id: ID });
    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'plan', id: ID });
    expect(invalidateQueries).not.toHaveBeenCalled();
    await tick(LIVE_COALESCE_MS - 1);
    expect(invalidateQueries).not.toHaveBeenCalled();
    await tick(1);

    expect(invalidateQueries).toHaveBeenCalledTimes(3);
    for (const call of invalidateQueries.mock.calls) expect(call).toEqual([expect.anything(), { cancelRefetch: false }]);
    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    await tick(LIVE_COALESCE_MS);
    expect(invalidateQueries).toHaveBeenCalledTimes(4);
  });

  it('[web-api:events-invalidation] the first ready re-reads nothing; the next ready, the resync and the bye re-read everything that is open, without cancelling what is in flight', () => {
    const invalidateQueries = vi.fn(() => Promise.resolve());
    const invalidation = createLiveInvalidation({ invalidateQueries });

    invalidation.handle({ type: 'ready', v: 1 });
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidation.handle({ type: 'ready', v: 1 });
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    invalidation.handle({ type: 'resync', v: 1 });
    invalidation.handle({ type: 'bye', v: 1, reason: 'server_closing' });
    expect(invalidateQueries).toHaveBeenCalledTimes(3);
    for (const call of invalidateQueries.mock.calls) expect(call).toEqual([{ queryKey: ['workspace'] }, { cancelRefetch: false }]);
  });

  it('[web-api:events-invalidation] dispose cancels what still waits for the window; an own scheduler also works', async () => {
    const invalidateQueries = vi.fn(() => Promise.resolve());
    const invalidation = createLiveInvalidation({ invalidateQueries });
    invalidation.handle({ type: 'change', v: 1, ws: WS, kind: 'activity', id: ID });
    invalidation.dispose();
    await tick(LIVE_COALESCE_MS * 4);
    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    const set = vi.fn<LiveScheduler['set']>((run) => setTimeout(run, 0));
    const clear = vi.fn<LiveScheduler['clear']>((handle) => {
      clearTimeout(handle);
    });
    const custom = createLiveInvalidation({ invalidateQueries }, { set, clear });
    custom.handle({ type: 'change', v: 1, ws: WS, kind: 'plan', id: ID });
    expect(set).toHaveBeenCalledWith(expect.any(Function), LIVE_COALESCE_MS);
    custom.dispose();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
