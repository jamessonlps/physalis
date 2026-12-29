import { describeError } from './wait.ts';

export type Cleanup = () => Promise<void>;

export async function runProof(name: string, body: (onCleanup: (cleanup: Cleanup) => void) => Promise<void>): Promise<void> {
  const cleanups: Cleanup[] = [];
  let cleaning: Promise<void> | undefined;

  const runCleanups = (): Promise<void> => {
    cleaning ??= (async () => {
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          await cleanup();
        } catch (error) {
          console.error(`[${name}] cleanup failed: ${describeError(error)}`);
          process.exitCode = 1;
        }
      }
    })();
    return cleaning;
  };

  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => {
      console.error(`[${name}] ${signal} received: cleaning up the prove environment`);
      void runCleanups().finally(() => {
        process.exit(code);
      });
    });
  }

  try {
    await body((cleanup) => {
      cleanups.push(cleanup);
    });
  } catch (error) {
    console.error(`[${name}] FAILED: ${describeError(error)}`);
    process.exitCode = 1;
  } finally {
    await runCleanups();
  }
}
