import {
  ActorId,
  AuthUser,
  EVENTS_MAX_QUEUED_FRAMES,
  EVENTS_MAX_STREAMS_PER_USER,
  EVENTS_PING_SECONDS,
  UserId,
  WorkspaceId,
  type WorkspaceSummary,
} from '@physalis/contracts';
import { PersistenceError, type ChangeSignal } from '@physalis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createEventsApp, createFakeChangeFeed, sseReader } from '../../../test-kit/events-kit.ts';
import { ACTOR_ID, BEARER, createFakeCore, memoryLogger, movableClock, TOKEN, USER, WORKSPACE_ID, WORKSPACES } from '../../../test-kit/fake-core.ts';
import { createEventHub, errorType } from './hub.ts';
import { type OpenStreamResult } from '../../platform/deps.ts';

const OTHER_WORKSPACE = WorkspaceId.parse('019a0000-0000-7000-8000-000000009001');
const OTHER_ACTOR = ActorId.parse('019a0000-0000-7000-8000-000000009002');
const ID = '019a0000-0000-7000-8000-000000009003';
const OTHER_USER = AuthUser.parse({ id: UserId.parse('019a0000-0000-7000-8000-000000009004'), email: 'another@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' });
const OTHER_TOKEN = 'O'.repeat(43);
const OTHER_BEARER = { Authorization: `Bearer ${OTHER_TOKEN}` };

const changeOf = (kind: 'activity' | 'plan', ws: string = WORKSPACE_ID): ChangeSignal => ({
  type: 'change',
  change: { v: 1, ws: WorkspaceId.parse(ws), kind, id: ID },
});
const notificationFor = (to: string, ws: string = WORKSPACE_ID): ChangeSignal => ({
  type: 'change',
  change: { v: 1, ws: WorkspaceId.parse(ws), kind: 'notification', id: ID, to: ActorId.parse(to) },
});

const twoPeople = {
  authenticate: (token: string) => Promise.resolve(token === TOKEN ? USER : token === OTHER_TOKEN ? OTHER_USER : null),
};

async function openStream(app: ReturnType<typeof createEventsApp>['app'], headers: Record<string, string> = BEARER) {
  const response = await app.request('/events', { headers });
  expect(response.status).toBe(200);
  return sseReader(response);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('[api:events-limit-per-person] at most 8 streams per person', () => {
  it('[api:events-limit-per-person] the ninth from the same user is 429 with Retry-After, another user is not affected and closing one frees the slot', async () => {
    const { app, hub, feed } = createEventsApp({ core: twoPeople });
    const readers = [];
    for (let index = 0; index < EVENTS_MAX_STREAMS_PER_USER; index += 1) readers.push(await openStream(app));

    const ninth = await app.request('/events', { headers: BEARER });
    expect(ninth.status).toBe(429);
    expect(ninth.headers.get('Retry-After')).toBe('30');
    expect(hub.streamCount()).toBe(8);

    feed.emit({ type: 'resync' });
    expect(await readers[0]?.next()).toEqual({ event: 'ready', data: { v: 1 } });
    expect(await readers[0]?.next()).toEqual({ event: 'resync', data: { v: 1 } });

    const other = await openStream(app, OTHER_BEARER);
    expect(await other.next()).toEqual({ event: 'ready', data: { v: 1 } });
    expect(hub.streamCount()).toBe(9);

    await readers[7]?.cancel();
    await vi.waitFor(() => {
      expect(hub.streamCount()).toBe(8);
    });
    expect((await app.request('/events', { headers: BEARER })).status).toBe(200);
  });

  it('[api:events-limit-per-person] requests at the same time do not exceed the limit, and the request that fails returns the slot', async () => {
    const { hub, feed } = createEventsApp();
    const hold = feed.holdNext();
    const signal = new AbortController().signal;
    const pending: Promise<OpenStreamResult>[] = [];
    for (let index = 0; index < EVENTS_MAX_STREAMS_PER_USER + 2; index += 1) pending.push(hub.open({ user: USER, token: TOKEN, signal }));
    expect((await pending[EVENTS_MAX_STREAMS_PER_USER]?.then((result) => result.kind)) ?? '').toBe('too_many');
    expect((await pending[EVENTS_MAX_STREAMS_PER_USER + 1]?.then((result) => result.kind)) ?? '').toBe('too_many');
    hold.release();
    const results = await Promise.all(pending.slice(0, EVENTS_MAX_STREAMS_PER_USER));
    expect(results.map((result) => result.kind)).toEqual(Array.from({ length: EVENTS_MAX_STREAMS_PER_USER }, () => 'stream'));
    await hub.close();

    const failing = createEventsApp();
    failing.feed.failNext(new PersistenceError(undefined, undefined));
    await expect(failing.hub.open({ user: USER, token: TOKEN, signal })).rejects.toBeInstanceOf(PersistenceError);
    for (let index = 0; index < EVENTS_MAX_STREAMS_PER_USER; index += 1) {
      expect((await failing.hub.open({ user: USER, token: TOKEN, signal })).kind).toBe('stream');
    }
    expect((await failing.hub.open({ user: USER, token: TOKEN, signal })).kind).toBe('too_many');
  });

  it('[api:events-limit-per-person] the cancellation signal of the request also returns the slot right away, and an already cancelled signal does not even take one', async () => {
    const { hub } = createEventsApp();
    const controller = new AbortController();
    const opened = await hub.open({ user: USER, token: TOKEN, signal: controller.signal });
    expect(opened.kind).toBe('stream');
    expect(hub.streamCount()).toBe(1);

    controller.abort();
    expect(hub.streamCount()).toBe(0);

    const already = new AbortController();
    already.abort();
    await hub.open({ user: USER, token: TOKEN, signal: already.signal });
    expect(hub.streamCount()).toBe(0);
  });
});

describe('[api:events-slow-client] client that does not read', () => {
  it('[api:events-slow-client] a queue above the limit closes the stream and releases the feed when it is the last one', async () => {
    const { app, hub, feed, logs, timer } = createEventsApp();
    const response = await app.request('/events', { headers: BEARER });
    expect(feed.subscribers()).toBe(1);

    for (let index = 0; index < EVENTS_MAX_QUEUED_FRAMES + 5; index += 1) feed.emit(changeOf('activity'));

    expect(hub.streamCount()).toBe(0);
    expect(feed.subscribers()).toBe(0);
    expect(timer.stopped()).toBe(1);
    const frames = await sseReader(response).all();
    expect(frames).toHaveLength(EVENTS_MAX_QUEUED_FRAMES);
    expect(frames[0]).toEqual({ event: 'ready', data: { v: 1 } });
    expect(frames.filter((frame) => 'event' in frame && frame.event === 'change')).toHaveLength(EVENTS_MAX_QUEUED_FRAMES - 1);
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ msg: 'event stream closed', close_reason: 'slow_client', streams_open: 0 }));
  });

  it('[api:events-slow-client] the slow stream closes by itself and the others keep receiving', async () => {
    const { app, hub, feed } = createEventsApp();
    const slow = await app.request('/events', { headers: BEARER });
    const fast = await openStream(app);
    expect(await fast.next()).toEqual({ event: 'ready', data: { v: 1 } });

    for (let index = 0; index < EVENTS_MAX_QUEUED_FRAMES + 2; index += 1) {
      feed.emit(changeOf('plan'));
      expect(await fast.next()).toMatchObject({ event: 'change' });
    }

    expect(hub.streamCount()).toBe(1);
    expect(feed.subscribers()).toBe(1);
    expect((await sseReader(slow).all()).length).toBe(EVENTS_MAX_QUEUED_FRAMES);
  });

  it('[api:events-slow-client] the bye of a full stream does not get through: it already closes as slow', async () => {
    const { app, hub, feed } = createEventsApp();
    const response = await app.request('/events', { headers: BEARER });
    for (let index = 0; index < EVENTS_MAX_QUEUED_FRAMES - 1; index += 1) feed.emit(changeOf('activity'));
    expect(hub.streamCount()).toBe(1);

    await hub.close();

    const frames = await sseReader(response).all();
    expect(frames).toHaveLength(EVENTS_MAX_QUEUED_FRAMES);
    expect(frames.some((frame) => 'event' in frame && frame.event === 'bye')).toBe(false);
  });
});

describe('[api:events-close-with-session] the clock round', () => {
  it('[api:events-close-with-session] a revoked session sends bye session_ended and closes; the slot and the feed come back', async () => {
    let revoked = false;
    const { app, hub, feed, timer } = createEventsApp({
      core: { authenticate: (token: string) => Promise.resolve(token === TOKEN && !revoked ? USER : null) },
    });
    const reader = await openStream(app);
    expect(await reader.next()).toEqual({ event: 'ready', data: { v: 1 } });
    expect(timer.intervalMs()).toBe(EVENTS_PING_SECONDS * 1000);

    revoked = true;
    await timer.fire();

    expect(await reader.next()).toEqual({ event: 'bye', data: { v: 1, reason: 'session_ended' } });
    expect(await reader.next()).toBeNull();
    expect(hub.streamCount()).toBe(0);
    expect(feed.subscribers()).toBe(0);
    expect(timer.stopped()).toBe(1);
  });

  it('[api:events-close-with-session] an expired session (the injected clock passes the expiry) also closes, without a fixed date written to the database', async () => {
    const expiresAt = new Date('2026-11-19T12:30:00.000Z');
    const { app, clock, timer } = createEventsApp({
      core: { authenticate: (token: string, now: Date) => Promise.resolve(token === TOKEN && now < expiresAt ? USER : null) },
    });
    const reader = await openStream(app);
    await reader.next();

    await timer.fire();
    expect(await reader.next()).toEqual({ comment: 'ping' });

    clock.set(new Date('2026-11-19T12:31:00.000Z'));
    await timer.fire();
    expect(await reader.next()).toEqual({ event: 'bye', data: { v: 1, reason: 'session_ended' } });
    expect(await reader.next()).toBeNull();
  });

  it('[api:events-close-with-session] with a valid session the round sends the ping and renews the workspaces: what the person gained starts to arrive and what they lost stops', async () => {
    let workspaces: WorkspaceSummary[] = WORKSPACES;
    const { app, feed, timer } = createEventsApp({ core: { listWorkspaces: () => Promise.resolve(workspaces) } });
    const reader = await openStream(app);
    await reader.next();

    feed.emit(changeOf('activity', OTHER_WORKSPACE));
    feed.emit(changeOf('activity'));
    expect(await reader.next()).toMatchObject({ event: 'change', data: { ws: WORKSPACE_ID } });

    workspaces = [{ id: OTHER_WORKSPACE, name: 'Another', role: 'owner', actor: { id: OTHER_ACTOR, name: 'Dev' } }];
    await timer.fire();
    expect(await reader.next()).toEqual({ comment: 'ping' });

    feed.emit(changeOf('activity'));
    feed.emit(changeOf('activity', OTHER_WORKSPACE));
    expect(await reader.next()).toMatchObject({ event: 'change', data: { ws: OTHER_WORKSPACE } });
  });

  it('[api:events-close-with-session] the database down in the round does not drop the stream: ping, log with no detail, and the next round tries again', async () => {
    let failing = false;
    const { app, hub, timer, logs } = createEventsApp({
      core: {
        authenticate: (token: string) =>
          failing ? Promise.reject(new PersistenceError('57P03', undefined)) : Promise.resolve(token === TOKEN ? USER : null),
      },
    });
    const reader = await openStream(app);
    await reader.next();

    failing = true;
    await timer.fire();
    expect(await reader.next()).toEqual({ comment: 'ping' });
    expect(hub.streamCount()).toBe(1);
    expect(logs.text()).not.toContain('57P03');
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ msg: 'event stream revalidation failed', error_type: 'PersistenceError', streams_open: 1 }));

    failing = false;
    await timer.fire();
    expect(await reader.next()).toEqual({ comment: 'ping' });
  });

  it('[api:events-close-with-session] a stream that closes during the round is skipped, and the one that closes while waiting for the check does not receive the ping', async () => {
    const gate = Promise.withResolvers<undefined>();
    let calls = 0;
    let gated = false;
    const { app, hub, timer } = createEventsApp({
      core: {
        authenticate: async () => {
          calls += 1;
          if (gated && calls === 1) await gate.promise;
          return USER;
        },
      },
    });
    const first = await openStream(app);
    const second = await openStream(app);
    const third = await openStream(app);
    for (const reader of [first, second, third]) await reader.next();
    expect(calls).toBe(3);
    calls = 0;
    gated = true;

    const running = timer.fire();
    await vi.waitFor(() => {
      expect(calls).toBe(1);
    });
    await second.cancel();
    await first.cancel();
    await vi.waitFor(() => {
      expect(hub.streamCount()).toBe(1);
    });
    gate.resolve(undefined);
    await running;

    expect(calls).toBe(2);
    expect(await third.next()).toEqual({ comment: 'ping' });
  });

  it('[api:events-close-with-session] the default clock runs every 25 s with a stream open and stops when the last one leaves', async () => {
    vi.useFakeTimers();
    const feed = createFakeChangeFeed();
    const logs = memoryLogger();
    const core = createFakeCore({ changes: feed });
    const hub = createEventHub({ core, clock: movableClock(new Date('2026-11-19T12:00:00.000Z')), logger: logs.logger });
    const controller = new AbortController();
    const opened = await hub.open({ user: USER, token: TOKEN, signal: controller.signal });
    if (opened.kind !== 'stream') throw new Error('should open');
    const reader = sseReader(opened.response);
    expect(await reader.next()).toEqual({ event: 'ready', data: { v: 1 } });

    await vi.advanceTimersByTimeAsync(EVENTS_PING_SECONDS * 1000);
    expect(await reader.next()).toEqual({ comment: 'ping' });
    await vi.advanceTimersByTimeAsync(EVENTS_PING_SECONDS * 1000);
    expect(await reader.next()).toEqual({ comment: 'ping' });

    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('[api:events-server-close] events.close()', () => {
  it('[api:events-server-close] sends bye server_closing to everyone, closes the bodies, zeroes the streams, releases the feed and refuses to open afterwards', async () => {
    const { app, hub, feed, timer } = createEventsApp({ core: twoPeople });
    const readers = [await openStream(app), await openStream(app), await openStream(app, OTHER_BEARER)];
    for (const reader of readers) await reader.next();

    await hub.close();

    for (const reader of readers) {
      expect(await reader.next()).toEqual({ event: 'bye', data: { v: 1, reason: 'server_closing' } });
      expect(await reader.next()).toBeNull();
    }
    expect(hub.streamCount()).toBe(0);
    expect(feed.subscribers()).toBe(0);
    expect(timer.stopped()).toBe(1);
    expect((await hub.open({ user: USER, token: TOKEN, signal: new AbortController().signal })).kind).toBe('closed');
    expect(feed.subscribeCalls()).toBe(1);
    await expect(hub.close()).resolves.toBeUndefined();
  });

  it('[api:events-server-close] closing with the hub empty does nothing, and closing with a request waiting on the feed refuses the request and releases the feed', async () => {
    const idle = createEventsApp();
    await idle.hub.close();
    expect(idle.feed.subscribeCalls()).toBe(0);

    const { hub, feed } = createEventsApp();
    const hold = feed.holdNext();
    const pending = hub.open({ user: USER, token: TOKEN, signal: new AbortController().signal });
    await vi.waitFor(() => {
      expect(feed.subscribeCalls()).toBe(1);
    });

    await hub.close();
    hold.release();

    expect((await pending).kind).toBe('closed');
    expect(feed.subscribers()).toBe(0);
    expect(hub.streamCount()).toBe(0);
  });
});

describe('[api:events-server-close] races on open and on cancel', () => {
  it('[api:events-server-close] close() at any point of the opening never leaves an open stream nor a subscribed feed', async () => {
    for (let ticks = 0; ticks < 24; ticks += 1) {
      const { hub, feed, timer } = createEventsApp();
      const pending = hub.open({ user: USER, token: TOKEN, signal: new AbortController().signal });
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      await hub.close();
      const result = await pending;

      expect(hub.streamCount(), `ticks=${String(ticks)}`).toBe(0);
      expect(feed.subscribers(), `ticks=${String(ticks)}`).toBe(0);
      expect(timer.started(), `ticks=${String(ticks)}`).toBe(timer.stopped());
      if (result.kind === 'stream') {
        expect((await sseReader(result.response).all()).at(-1), `ticks=${String(ticks)}`).toEqual({ event: 'bye', data: { v: 1, reason: 'server_closing' } });
      } else {
        expect(result.kind).toBe('closed');
      }
    }
  });

  it('[api:events-server-close] cancelling the body takes effect right away: a notice, a bye or close() right after do not throw', async () => {
    const { hub, feed, timer } = createEventsApp();
    const opened = await hub.open({ user: USER, token: TOKEN, signal: new AbortController().signal });
    if (opened.kind !== 'stream' || opened.response.body === null) throw new Error('should open');

    void opened.response.body.cancel();

    expect(hub.streamCount()).toBe(0);
    expect(feed.subscribers()).toBe(0);
    expect(timer.stopped()).toBe(1);
    expect(() => {
      feed.emit(changeOf('activity'));
    }).not.toThrow();
    await expect(hub.close()).resolves.toBeUndefined();
  });

  it('[api:events-slow-client] cancelling the body and then having the queue full does not try to close the cancelled body', async () => {
    const { hub, feed } = createEventsApp();
    const opened = await hub.open({ user: USER, token: TOKEN, signal: new AbortController().signal });
    if (opened.kind !== 'stream' || opened.response.body === null) throw new Error('should open');

    void opened.response.body.cancel();
    for (let index = 0; index < EVENTS_MAX_QUEUED_FRAMES + 2; index += 1) {
      expect(() => {
        feed.emit(changeOf('activity'));
      }).not.toThrow();
    }

    expect(hub.streamCount()).toBe(0);
  });
});

describe('[api:events-distribution] who receives what', () => {
  it('[api:events-distribution] the log carries only the error type: the class name, or the typeof of a value that is not an Error', () => {
    expect(errorType(new PersistenceError('57P03', undefined))).toBe('PersistenceError');
    expect(errorType('loose text')).toBe('string');
    expect(errorType(undefined)).toBe('undefined');
  });

  it('[api:events-distribution] the ready comes first, the change carries only v, ws, kind and id, and the feed is subscribed once for several streams', async () => {
    const { app, hub, feed, timer } = createEventsApp();
    const first = await openStream(app);
    const second = await openStream(app);
    expect(await first.next()).toEqual({ event: 'ready', data: { v: 1 } });
    expect(await second.next()).toEqual({ event: 'ready', data: { v: 1 } });
    expect(feed.subscribeCalls()).toBe(1);
    expect(timer.started()).toBe(1);

    feed.emit(notificationFor(ACTOR_ID));
    feed.emit(changeOf('plan'));

    expect(await first.next()).toEqual({ event: 'change', data: { v: 1, ws: WORKSPACE_ID, kind: 'notification', id: ID } });
    expect(await first.next()).toEqual({ event: 'change', data: { v: 1, ws: WORKSPACE_ID, kind: 'plan', id: ID } });
    expect(await second.next()).toEqual({ event: 'change', data: { v: 1, ws: WORKSPACE_ID, kind: 'notification', id: ID } });
    expect(hub.streamCount()).toBe(2);
  });

  it('[api:events-distribution] a workspace the person is not a member of and a notification from another actor do not arrive; the resync goes to everyone', async () => {
    const { app, feed } = createEventsApp({ core: twoPeople });
    const mine = await openStream(app);
    await mine.next();

    feed.emit(changeOf('activity', OTHER_WORKSPACE));
    feed.emit(notificationFor(OTHER_ACTOR));
    feed.emit(notificationFor(OTHER_ACTOR, OTHER_WORKSPACE));
    feed.emit({ type: 'resync' });
    feed.emit(changeOf('activity'));

    expect(await mine.next()).toEqual({ event: 'resync', data: { v: 1 } });
    expect(await mine.next()).toMatchObject({ event: 'change', data: { kind: 'activity', ws: WORKSPACE_ID } });
  });

  it('[api:events-distribution] a workspace with no actor for the person in the database: the activity arrives, the notification does not', async () => {
    const { app, feed } = createEventsApp({
      core: { listWorkspaces: () => Promise.resolve([{ id: WORKSPACE_ID, name: 'No actor', role: 'owner', actor: null }]) },
    });
    const reader = await openStream(app);
    await reader.next();

    feed.emit(notificationFor(ACTOR_ID));
    feed.emit(changeOf('activity'));

    expect(await reader.next()).toMatchObject({ event: 'change', data: { kind: 'activity' } });
  });

  it('[api:events-distribution] the feed is created only with the first stream: with no stream, nothing was subscribed or started', () => {
    const { hub, feed, timer } = createEventsApp();

    expect(feed.subscribeCalls()).toBe(0);
    expect(timer.started()).toBe(0);
    expect(hub.streamCount()).toBe(0);
  });

  it('[api:events-distribution] the last stream to leave releases the feed and the clock, and a new stream starts them again', async () => {
    const { app, hub, feed, timer } = createEventsApp();
    const first = await openStream(app);
    const second = await openStream(app);

    await first.cancel();
    await vi.waitFor(() => {
      expect(hub.streamCount()).toBe(1);
    });
    expect(feed.subscribers()).toBe(1);
    await second.cancel();
    await vi.waitFor(() => {
      expect(hub.streamCount()).toBe(0);
    });
    expect(feed.subscribers()).toBe(0);
    expect(timer.stopped()).toBe(1);

    await openStream(app);
    expect(feed.subscribeCalls()).toBe(2);
    expect(timer.started()).toBe(2);
  });

  it('[api:events-distribution] the logs of the hub carry only streams_open and close_reason', async () => {
    const { app, logs, feed } = createEventsApp();
    const reader = await openStream(app);
    await reader.next();
    feed.emit(changeOf('activity'));
    await reader.cancel();
    await vi.waitFor(() => {
      expect(logs.parsed()).toContainEqual(expect.objectContaining({ close_reason: 'client_closed' }));
    });

    const lines = z.array(z.record(z.string(), z.unknown())).parse(logs.parsed());
    const hubLines = lines.filter((line) => 'streams_open' in line);
    expect(hubLines.map((line) => Object.keys(line).filter((key) => !['level', 'time'].includes(key)).sort())).toEqual([
      ['msg', 'streams_open'],
      ['close_reason', 'msg', 'streams_open'],
    ]);
  });
});
