import { parseLiveEvent, type ChangeKind, type LiveEvent } from '@physalis/contracts';
import type { QueryClient, QueryFilters } from '@tanstack/react-query';

import { retryAfterSecondsOf } from '../core/errors';
import { githubKeys } from '../query-keys/github';
import { referenceKeys } from '../query-keys/item-references';
import { planKeys } from '../query-keys/plans';
import { queryKeys } from '../query-keys/index';

export interface SseMessage {
  readonly event: string;
  readonly data: string;
}

export function createSseParser() {
  let carriedReturn = '';
  let partial = '';
  let event = '';
  let data: string[] = [];

  function line(text: string, out: SseMessage[]): void {
    if (text === '') {
      if (data.length > 0) out.push({ event: event === '' ? 'message' : event, data: data.join('\n') });
      event = '';
      data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    const rest = colon === -1 ? '' : text.slice(colon + 1);
    const value = rest.startsWith(' ') ? rest.slice(1) : rest;
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }

  return {
    push(chunk: string): SseMessage[] {
      const joined = carriedReturn + chunk;
      carriedReturn = joined.endsWith('\r') ? '\r' : '';
      const text = (carriedReturn === '' ? joined : joined.slice(0, -1)).replace(/\r\n|\r/g, '\n');
      const lines = (partial + text).split('\n');
      partial = lines.splice(-1, 1).join('');
      const out: SseMessage[] = [];
      for (const complete of lines) line(complete, out);
      return out;
    },
  };
}

type TimerHandle = ReturnType<typeof setTimeout>;

export interface LiveScheduler {
  set(run: () => void, ms: number): TimerHandle;
  clear(handle: TimerHandle): void;
}

const defaultScheduler: LiveScheduler = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => {
    clearTimeout(handle);
  },
};

export const LIVE_IDLE_MS = 60_000;
export const LIVE_COALESCE_MS = 250;
const BACKOFF_START_MS = 1000;
const BACKOFF_CEILING_MS = 30_000;
const BACKOFF_JITTER = 0.2;

export function liveBackoffMs(attempt: number, random: () => number): number {
  const base = Math.min(BACKOFF_START_MS * 2 ** attempt, BACKOFF_CEILING_MS);
  return Math.round(base * (1 + (random() * 2 - 1) * BACKOFF_JITTER));
}

export interface LiveEventsOptions {
  onEvent: (event: LiveEvent) => void;
  onUnauthenticated: () => void;
  baseUrl?: string;
  fetch?: typeof fetch;
  scheduler?: LiveScheduler;
  random?: () => number;
  now?: () => Date;
  log?: (message: string, fields: { status: number }) => void;
}

export interface LiveEventsClient {
  start(): void;
  stop(): void;
}

export function createLiveEvents(options: LiveEventsOptions): LiveEventsClient {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const scheduler = options.scheduler ?? defaultScheduler;
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => new Date());
  const log =
    options.log ??
    ((message: string, fields: { status: number }) => {
      console.warn(message, fields);
    });
  const url = `${options.baseUrl ?? '/api'}/events`;

  interface Connection {
    readonly abort: AbortController;
    idle: TimerHandle | undefined;
  }

  let stopped = true;
  let attempt = 0;
  let current: Connection | undefined;
  let retryTimer: TimerHandle | undefined;

  function clearIdle(connection: Connection): void {
    if (connection.idle !== undefined) scheduler.clear(connection.idle);
    connection.idle = undefined;
  }

  function retry(minimumMs = 0): void {
    const delay = Math.max(minimumMs, liveBackoffMs(attempt, random));
    attempt += 1;
    retryTimer = scheduler.set(() => {
      retryTimer = undefined;
      void connect();
    }, delay);
  }

  function stop(): void {
    stopped = true;
    if (current !== undefined) {
      current.abort.abort();
      clearIdle(current);
    }
    current = undefined;
    if (retryTimer !== undefined) scheduler.clear(retryTimer);
    retryTimer = undefined;
  }

  async function read(body: ReadableStream<Uint8Array>, connection: Connection): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser();
    const arm = (): void => {
      clearIdle(connection);
      connection.idle = scheduler.set(() => {
        connection.abort.abort();
      }, LIVE_IDLE_MS);
    };
    arm();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || current !== connection) break;
        arm();
        for (const message of parser.push(decoder.decode(chunk.value, { stream: true }))) {
          const event = parseLiveEvent(message.event, message.data);
          if (event === null) continue;
          if (event.type === 'ready') attempt = 0;
          options.onEvent(event);
        }
      }
    } catch {
      if (current !== connection) return;
    } finally {
      clearIdle(connection);
    }
    if (current === connection) retry();
  }

  async function connect(): Promise<void> {
    const connection: Connection = { abort: new AbortController(), idle: undefined };
    current = connection;
    let response: Response;
    try {
      response = await doFetch(url, { headers: { Accept: 'text/event-stream' }, credentials: 'same-origin', cache: 'no-store', signal: connection.abort.signal });
    } catch {
      if (current === connection) retry();
      return;
    }
    if (current !== connection) return;
    if (response.status === 401) {
      stop();
      options.onUnauthenticated();
      return;
    }
    if (response.status === 403 || response.status === 404) {
      stop();
      log('The event stream was refused and will not reconnect.', { status: response.status });
      return;
    }
    if (response.status === 429) {
      retry((retryAfterSecondsOf(response.headers.get('Retry-After'), now()) ?? 0) * 1000);
      return;
    }
    if (!response.ok || response.body === null) {
      retry();
      return;
    }
    await read(response.body, connection);
  }

  return {
    start: () => {
      if (!stopped) return;
      stopped = false;
      attempt = 0;
      void connect();
    },
    stop,
  };
}

const NOT_ON_ACTIVITY: ReadonlySet<string> = new Set(['backup', 'ai', 'connections', 'plans']);

function touchedByActivity(queryKey: readonly unknown[]): boolean {
  return !NOT_ON_ACTIVITY.has(String(queryKey[2])) || (queryKey[2] === 'ai' && queryKey[3] === 'providers');
}

export function keysAffectedByLiveChange(workspaceId: string, kind: ChangeKind): QueryFilters[] {
  switch (kind) {
    case 'activity':
      return [{ queryKey: queryKeys.workspace(workspaceId), predicate: (query) => touchedByActivity(query.queryKey) }];
    case 'notification':
      return [{ queryKey: queryKeys.notifications(workspaceId) }];
    case 'plan':
      return [{ queryKey: planKeys.all(workspaceId) }];
    case 'links':
      return [{ queryKey: referenceKeys.all(workspaceId) }];
    case 'github':
      return [{ queryKey: githubKeys.all(workspaceId) }];
  }
}

export interface LiveInvalidation {
  handle(event: LiveEvent): void;
  dispose(): void;
}

export function createLiveInvalidation(client: Pick<QueryClient, 'invalidateQueries'>, scheduler: LiveScheduler = defaultScheduler): LiveInvalidation {
  const waiting = new Map<string, TimerHandle>();
  let readyCount = 0;

  function refetchAll(): void {
    void client.invalidateQueries({ queryKey: ['workspace'] }, { cancelRefetch: false });
  }

  return {
    handle: (event) => {
      switch (event.type) {
        case 'ready':
          readyCount += 1;
          if (readyCount > 1) refetchAll();
          return;
        case 'resync':
        case 'bye':
          refetchAll();
          return;
        case 'change': {
          const key = `${event.ws}:${event.kind}`;
          if (waiting.has(key)) return;
          waiting.set(
            key,
            scheduler.set(() => {
              waiting.delete(key);
              for (const filters of keysAffectedByLiveChange(event.ws, event.kind)) void client.invalidateQueries(filters, { cancelRefetch: false });
            }, LIVE_COALESCE_MS),
          );
        }
      }
    },
    dispose: () => {
      for (const handle of waiting.values()) scheduler.clear(handle);
      waiting.clear();
    },
  };
}
