export interface SignalSource {
  once(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

export function installShutdown(
  source: SignalSource,
  closers: readonly (() => Promise<void>)[],
  exit: (code: number) => void,
): void {
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      let code = 0;
      for (const close of closers) {
        try {
          await close();
        } catch {
          code = 1;
        }
      }
      exit(code);
    })();
  };
  source.once('SIGINT', stop);
  source.once('SIGTERM', stop);
}

export function apiClosers(parts: {
  readonly events: { close(): Promise<void> };
  readonly server: { close(): Promise<void> };
  readonly core: { close(): Promise<void> };
  readonly telemetry: { shutdown(): Promise<void> };
}): readonly (() => Promise<void>)[] {
  return [() => parts.events.close(), () => parts.server.close(), () => parts.core.close(), () => parts.telemetry.shutdown()];
}
