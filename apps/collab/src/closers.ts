import type { Closer } from './shutdown.ts';

export interface CollabParts {
  readonly runtime: { readonly stop: (options?: { readonly timeoutMs?: number }) => Promise<void> };
  readonly server: { readonly close: (timeoutMs: number) => Promise<void> };
  readonly store: { readonly close: () => Promise<void> };
  readonly telemetry: { readonly shutdown: () => Promise<void> };
  readonly stopTimeoutMs: number;
}

export function collabClosers(parts: CollabParts): Closer[] {
  return [
    { name: 'runtime', close: () => parts.runtime.stop({ timeoutMs: parts.stopTimeoutMs }) },
    { name: 'server', close: () => parts.server.close(parts.stopTimeoutMs) },
    { name: 'database', close: () => parts.store.close() },
    { name: 'telemetry', close: () => parts.telemetry.shutdown() },
  ];
}
