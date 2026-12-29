import type { Closer } from './shutdown.ts';

export interface WorkerParts {
  readonly heartbeat: { readonly stop: () => Promise<void> } | undefined;
  readonly runtime: { readonly stop: (options?: { readonly timeoutMs?: number }) => Promise<void> };
  readonly bindings: { readonly close: () => Promise<void> };
  readonly telemetry: { readonly shutdown: () => Promise<void> };
  readonly stopTimeoutMs: number;
}

export function workerClosers(parts: WorkerParts): Closer[] {
  return [
    {
      name: 'runtime',
      close: async () => {
        await parts.heartbeat?.stop();
        await parts.runtime.stop({ timeoutMs: parts.stopTimeoutMs });
      },
    },
    { name: 'database', close: () => parts.bindings.close() },
    { name: 'telemetry', close: () => parts.telemetry.shutdown() },
  ];
}
