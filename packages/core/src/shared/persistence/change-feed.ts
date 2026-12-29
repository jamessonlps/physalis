import { EVENTS_CHANNEL } from '@physalis/contracts';
import { createLogger, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { Client, type ClientConfig, type Notification } from 'pg';
import { parseChangePayload, reconnectDelayMs, type ChangeFeed, type ChangeSignal } from '../domain/change-feed.ts';
import type { ChangeListener } from '../domain/change-feed.ts';
import { errorTypeOf } from './error-type.ts';
import { PersistenceError, toPersistenceError } from './transaction.ts';

export const CHANGE_FEED_APPLICATION_NAME = 'physalis-change-feed';

export interface ChangeFeedLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface ChangeFeedOptions {
  readonly log?: ChangeFeedLog;
  readonly reconnectDelay?: (attempt: number) => number;
  readonly createClient?: (config: ClientConfig) => Client;
}

export interface ClosableChangeFeed extends ChangeFeed {
  close(): Promise<void>;
}

export function createChangeFeed(config: ClientConfig, options: ChangeFeedOptions = {}): ClosableChangeFeed {
  const listeners = new Set<ChangeListener>();
  const delayOf = options.reconnectDelay ?? reconnectDelayMs;
  const newClient = options.createClient ?? ((clientConfig: ClientConfig) => new Client(clientConfig));
  const log = options.log ?? createLogger();

  let client: Client | undefined;
  let connecting: Promise<void> | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let attempt = 0;
  let lost = false;
  let closed = false;
  let discarded = 0;
  let pending = 0;

  const emit = (signal: ChangeSignal): void => {
    for (const listener of [...listeners]) {
      try {
        listener(signal);
      } catch (error) {
        log.warn({ error_type: errorTypeOf(error) }, 'change listener subscriber failed');
      }
    }
  };

  const onNotification = (message: Notification): void => {
    const change = parseChangePayload(message.payload);
    if (change === null) {
      discarded += 1;
      log.warn({ discarded_count: discarded }, 'invalid change notice discarded');
      return;
    }
    emit({ type: 'change', change });
  };

  const idle = (): boolean => closed || (listeners.size === 0 && pending === 0);

  const clearRetry = (): void => {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
  };

  const dispose = (target: Client): void => {
    target.removeAllListeners('notification');
    void target.end();
  };

  const lose = (target: Client): void => {
    if (client !== target) return;
    client = undefined;
    lost = true;
    dispose(target);
    log.warn({}, 'change listener dropped');
    scheduleReconnect();
  };

  const connectOnce = async (): Promise<void> => {
    const target = newClient({ ...config, application_name: CHANGE_FEED_APPLICATION_NAME, keepAlive: true });
    target.on('error', () => {
      lose(target);
    });
    target.on('end', () => {
      lose(target);
    });
    try {
      await withSpan(
        SPAN_NAMES.changeFeedConnect,
        { workspace_id: 'none', session_id: NO_SESSION, feature: 'events' },
        async () => {
          await target.connect();
          target.on('notification', onNotification);
          await target.query(`LISTEN "${EVENTS_CHANNEL}"`);
        },
        { root: true },
      );
    } catch (error) {
      dispose(target);
      throw toPersistenceError(error);
    }
    if (closed) {
      dispose(target);
      throw new PersistenceError(undefined, undefined);
    }
    client = target;
    attempt = 0;
    clearRetry();
    if (lost) {
      lost = false;
      emit({ type: 'resync' });
    }
  };

  const ensureConnected = async (): Promise<void> => {
    if (client !== undefined) return;
    connecting ??= connectOnce().finally(() => {
      connecting = undefined;
    });
    await connecting;
  };

  const teardown = (): void => {
    clearRetry();
    lost = false;
    attempt = 0;
    const current = client;
    client = undefined;
    if (current !== undefined) dispose(current);
  };

  function scheduleReconnect(): void {
    if (idle()) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      ensureConnected().then(
        () => {
          if (idle()) teardown();
        },
        (error: unknown) => {
          attempt += 1;
          log.warn({ error_type: errorTypeOf(error), attempt }, 'change listener did not reconnect');
          scheduleReconnect();
        },
      );
    }, delayOf(attempt));
  }

  return {
    subscribe: async (listener) => {
      if (closed) throw new PersistenceError(undefined, undefined);
      pending += 1;
      try {
        await ensureConnected();
        listeners.add(listener);
      } finally {
        pending -= 1;
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
        if (idle()) teardown();
      };
    },
    close: async () => {
      closed = true;
      listeners.clear();
      teardown();
      await connecting?.catch(() => {});
    },
  };
}
