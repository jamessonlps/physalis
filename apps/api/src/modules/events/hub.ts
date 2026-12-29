import {
  EVENTS_MAX_QUEUED_FRAMES,
  EVENTS_MAX_STREAMS_PER_USER,
  EVENTS_PING_SECONDS,
  EVENTS_VERSION,
  type AuthUser,
  type ByeReason,
  type LiveEvent,
  type UserId,
  type WorkspaceSummary,
} from '@physalis/contracts';
import { isVisibleTo, type ApiCore, type ChangeAudience, type ChangeSignal } from '@physalis/core';
import type { createLogger } from '@physalis/telemetry';
import { recordEventStream } from './metrics.ts';
import { EVENTS_HEADERS, liveFrame, PING_FRAME } from './frame.ts';
import type { EventHub } from '../../platform/deps.ts';

type HubLogger = ReturnType<typeof createLogger>;
interface HubClock {
  now(): Date;
}

export function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

export interface HubTimer {
  every(run: () => Promise<void>, ms: number): () => void;
}

const intervalTimer: HubTimer = {
  every: (run, ms) => {
    const handle = setInterval(() => {
      void run();
    }, ms);
    handle.unref();
    return () => {
      clearInterval(handle);
    };
  },
};

export interface EventHubOptions {
  readonly timer?: HubTimer;
}

export interface EventHubDeps {
  readonly core: Pick<ApiCore, 'authenticate' | 'listWorkspaces' | 'changes'>;
  readonly clock: HubClock;
  readonly logger: HubLogger;
}

type CloseReason = 'client_closed' | 'session_ended' | 'server_closing' | 'slow_client';

interface LiveStream {
  readonly userId: UserId;
  readonly token: string;
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  audience: ChangeAudience;
  closed: boolean;
}

function audienceOf(workspaces: readonly WorkspaceSummary[]): ChangeAudience {
  return new Map(workspaces.map((workspace) => [workspace.id, workspace.actor?.id ?? null]));
}

function queueIsFull(controller: ReadableStreamDefaultController<Uint8Array>): boolean {
  return !(Number(controller.desiredSize) > 0);
}

export function createEventHub(deps: EventHubDeps, options: EventHubOptions = {}): EventHub {
  const timer = options.timer ?? intervalTimer;
  const encoder = new TextEncoder();
  const streams = new Set<LiveStream>();
  const perUser = new Map<string, number>();
  let opening = 0;
  let closed = false;
  let feedReady: Promise<void> | undefined;
  let unsubscribeFeed: (() => void) | undefined;
  let stopTimer: (() => void) | undefined;

  const isClosed = (): boolean => closed;

  const slotsOf = (userId: string): number => perUser.get(userId) ?? 0;

  const releaseSlot = (userId: string): void => {
    const remaining = slotsOf(userId) - 1;
    if (remaining > 0) perUser.set(userId, remaining);
    else perUser.delete(userId);
  };

  const releaseIfIdle = (): void => {
    if (streams.size > 0 || opening > 0) return;
    unsubscribeFeed?.();
    unsubscribeFeed = undefined;
    feedReady = undefined;
    stopTimer?.();
    stopTimer = undefined;
  };

  const closeStream = (stream: LiveStream, reason: CloseReason): void => {
    if (stream.closed) return;
    stream.closed = true;
    streams.delete(stream);
    recordEventStream(-1);
    releaseSlot(stream.userId);
    if (reason !== 'client_closed') stream.controller.close();
    deps.logger.info({ streams_open: streams.size, close_reason: reason }, 'event stream closed');
    releaseIfIdle();
  };

  const push = (stream: LiveStream, frame: string): void => {
    if (stream.closed) return;
    if (queueIsFull(stream.controller)) {
      closeStream(stream, 'slow_client');
      return;
    }
    stream.controller.enqueue(encoder.encode(frame));
  };

  const endStream = (stream: LiveStream, reason: ByeReason): void => {
    const event: LiveEvent = { type: 'bye', v: EVENTS_VERSION, reason };
    push(stream, liveFrame(event));
    closeStream(stream, reason);
  };

  const dispatch = (signal: ChangeSignal): void => {
    for (const stream of [...streams]) {
      if (signal.type === 'resync') {
        push(stream, liveFrame({ type: 'resync', v: EVENTS_VERSION }));
      } else if (isVisibleTo(signal.change, stream.audience)) {
        const { ws, kind, id } = signal.change;
        push(stream, liveFrame({ type: 'change', v: EVENTS_VERSION, ws, kind, id }));
      }
    }
  };

  const ensureFeed = (): Promise<void> => {
    feedReady ??= deps.core.changes.subscribe(dispatch).then(
      (unsubscribe) => {
        unsubscribeFeed = unsubscribe;
      },
      (error: unknown) => {
        feedReady = undefined;
        throw error;
      },
    );
    return feedReady;
  };

  const round = async (): Promise<void> => {
    for (const stream of [...streams]) {
      if (stream.closed) continue;
      try {
        const user = await deps.core.authenticate(stream.token, deps.clock.now());
        if (user === null) {
          endStream(stream, 'session_ended');
          continue;
        }
        stream.audience = audienceOf(await deps.core.listWorkspaces(stream.userId));
      } catch (error) {
        deps.logger.warn({ error_type: errorType(error), streams_open: streams.size }, 'event stream revalidation failed');
      }
      push(stream, PING_FRAME);
    }
  };

  const admit = async (user: AuthUser): Promise<ChangeAudience> => {
    perUser.set(user.id, slotsOf(user.id) + 1);
    opening += 1;
    try {
      const audience = audienceOf(await deps.core.listWorkspaces(user.id));
      await ensureFeed();
      return audience;
    } catch (error) {
      releaseSlot(user.id);
      throw error;
    } finally {
      opening -= 1;
    }
  };

  const register = (
    user: AuthUser,
    token: string,
    audience: ChangeAudience,
    controller: ReadableStreamDefaultController<Uint8Array>,
    gone: AbortSignal,
    signal: AbortSignal,
  ): void => {
    const stream: LiveStream = { userId: user.id, token, controller, audience, closed: false };
    streams.add(stream);
    recordEventStream(1);
    stopTimer ??= timer.every(round, EVENTS_PING_SECONDS * 1000);
    controller.enqueue(encoder.encode(liveFrame({ type: 'ready', v: EVENTS_VERSION })));
    const onGone = (): void => {
      closeStream(stream, 'client_closed');
    };
    gone.addEventListener('abort', onGone, { once: true });
    if (signal.aborted) onGone();
    else signal.addEventListener('abort', onGone, { once: true });
    deps.logger.info({ streams_open: streams.size }, 'event stream opened');
  };

  return {
    streamCount: () => streams.size,
    open: async ({ user, token, signal }) => {
      if (closed) return { kind: 'closed' };
      if (slotsOf(user.id) >= EVENTS_MAX_STREAMS_PER_USER) return { kind: 'too_many' };
      let audience: ChangeAudience;
      try {
        audience = await admit(user);
      } catch (error) {
        releaseIfIdle();
        throw error;
      }
      if (isClosed()) {
        releaseSlot(user.id);
        releaseIfIdle();
        return { kind: 'closed' };
      }
      const gone = new AbortController();
      const body = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            register(user, token, audience, controller, gone.signal, signal);
          },
          cancel: () => {
            gone.abort();
          },
        },
        { highWaterMark: EVENTS_MAX_QUEUED_FRAMES },
      );
      return { kind: 'stream', response: new Response(body, { status: 200, headers: EVENTS_HEADERS }) };
    },
    close: () => {
      closed = true;
      for (const stream of [...streams]) endStream(stream, 'server_closing');
      releaseIfIdle();
      return Promise.resolve();
    },
  };
}
