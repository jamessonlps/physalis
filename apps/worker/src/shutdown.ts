export interface SignalSource {
  once(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown;
}

export interface Closer {
  readonly name: string;
  readonly close: () => Promise<void>;
}

export interface ShutdownLog {
  error(fields: Record<string, unknown>, message: string): void;
}

export function installShutdown(
  source: SignalSource,
  closers: readonly Closer[],
  log: ShutdownLog,
  exit: (code: number) => void,
): void {
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      let code = 0;
      for (const closer of closers) {
        try {
          await closer.close();
        } catch {
          log.error({ step: closer.name }, 'failed to close');
          code = 1;
        }
      }
      exit(code);
    })();
  };
  source.once('SIGINT', stop);
  source.once('SIGTERM', stop);
}
