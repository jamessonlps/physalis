import { useEffect, useState, useSyncExternalStore } from 'react';

import * as store from './engine/store';
import type { QueryResult } from '../hook-types';
import type { AppState } from './engine/types';

export const SIMULATED_LATENCY_MS = 900;

export function settle<T>(effect: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(effect());
  });
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export function sizeLabel(bytes: number): string {
  return bytes < 1024 * 1024 ? `${String(Math.max(1, Math.round(bytes / 1024)))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function useAppState(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

export function useSimulatedPending(key: string, enabled: boolean): boolean {
  const [readyKey, setReadyKey] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = window.setTimeout(() => {
      setReadyKey(key);
    }, SIMULATED_LATENCY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [key, enabled]);
  return enabled && readyKey !== key;
}

export function success<T>(data: T): QueryResult<T> {
  return { status: 'success', data, error: null };
}

export const PENDING = { status: 'pending', data: undefined, error: null } as const;

export function failure(message: string): QueryResult<never> {
  return { status: 'error', data: undefined, error: new Error(message) };
}
