import type { ApiCore, ChangeFeed, ChangeListener, ChangeSignal } from '@physalis/core';
import { createApp } from '../src/app.ts';
import type { AppConfig } from '../src/platform/deps.ts';
import { createEventHub, type EventHubOptions, type HubTimer } from '../src/modules/events/hub.ts';
import { type EventHub } from '../src/platform/deps.ts';
export { createEventHub } from '../src/modules/events/hub.ts';
import { createFakeCore, memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from './fake-core.ts';

export interface FakeChangeFeed extends ChangeFeed {
  emit(signal: ChangeSignal): void;
  subscribers(): number;
  subscribeCalls(): number;
  failNext(error: Error): void;
  holdNext(): { release(): void };
}

export function createFakeChangeFeed(): FakeChangeFeed {
  const listeners = new Set<ChangeListener>();
  let calls = 0;
  let failure: Error | undefined;
  let gate: Promise<void> | undefined;
  return {
    emit: (signal) => {
      for (const listener of [...listeners]) listener(signal);
    },
    subscribers: () => listeners.size,
    subscribeCalls: () => calls,
    failNext: (error) => {
      failure = error;
    },
    holdNext: () => {
      const held = Promise.withResolvers<undefined>();
      gate = held.promise;
      return {
        release: () => {
          held.resolve(undefined);
        },
      };
    },
    subscribe: async (listener) => {
      calls += 1;
      const waiting = gate;
      gate = undefined;
      await waiting;
      const rejected = failure;
      failure = undefined;
      if (rejected !== undefined) throw rejected;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type SseItem = { readonly event: string; readonly data: unknown } | { readonly comment: string };

export function sseReader(response: Response) {
  if (response.body === null) throw new Error('the response has no body');
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let received = '';
  let done = false;
  const parse = (block: string): SseItem => {
    const comment = block.split('\n').find((line) => line.startsWith(':'));
    if (comment !== undefined) return { comment: comment.slice(1).trim() };
    const event = block.split('\n').find((line) => line.startsWith('event: '))?.slice('event: '.length) ?? '';
    const data = block.split('\n').find((line) => line.startsWith('data: '))?.slice('data: '.length) ?? '';
    const parsed: unknown = JSON.parse(data);
    return { event, data: parsed };
  };
  const next = async (): Promise<SseItem | null> => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return parse(block);
      }
      if (done) return null;
      const chunk = await reader.read();
      if (chunk.done) done = true;
      else {
        const text = decoder.decode(chunk.value, { stream: true });
        buffer += text;
        received += text;
      }
    }
  };
  return {
    next,
    all: async (): Promise<SseItem[]> => {
      const items: SseItem[] = [];
      for (let item = await next(); item !== null; item = await next()) items.push(item);
      return items;
    },
    text: (): string => received,
    cancel: () => reader.cancel(),
  };
}

export function manualTimer(): HubTimer & { fire(): Promise<void>; started(): number; stopped(): number; intervalMs(): number | undefined } {
  let current: (() => Promise<void>) | undefined;
  let started = 0;
  let stopped = 0;
  let interval: number | undefined;
  return {
    every: (run, ms) => {
      started += 1;
      interval = ms;
      current = run;
      return () => {
        stopped += 1;
        current = undefined;
      };
    },
    fire: () => (current === undefined ? Promise.reject(new Error('the hub clock is not on')) : current()),
    started: () => started,
    stopped: () => stopped,
    intervalMs: () => interval,
  };
}

export function createEventsApp(options: { core?: Partial<ApiCore>; config?: Partial<AppConfig>; hub?: EventHubOptions } = {}) {
  const feed = createFakeChangeFeed();
  const logs = memoryLogger();
  const clock = movableClock(new Date('2026-11-19T12:00:00.000Z'));
  const timer = manualTimer();
  const core = createFakeCore({ changes: feed, ...options.core });
  const hub: EventHub = createEventHub({ core, clock, logger: logs.logger }, { timer, ...options.hub });
  const app = createApp({ core, ai: TEST_AI, clock, config: { ...TEST_CONFIG, ...options.config }, logger: logs.logger, events: hub });
  return { app, hub, feed, timer, clock, logs, core };
}
