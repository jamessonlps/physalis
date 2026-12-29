import { BackupError } from '@physalis/backup';

export const API_READY_TIMEOUT_MS = 60_000;
export const API_READY_POLL_MS = 200;
export const API_STOP_GRACE_MS = 10_000;

export interface ReadinessPorts {
  ready(): Promise<boolean>;
  exited(): boolean;
  now(): number;
  sleep(ms: number): Promise<void>;
  readonly signal: AbortSignal;
}

export async function waitForApiReady(ports: ReadinessPorts, timeoutMs: number = API_READY_TIMEOUT_MS): Promise<void> {
  const deadline = ports.now() + timeoutMs;
  for (;;) {
    ports.signal.throwIfAborted();
    if (ports.exited()) throw new BackupError('api_start_failed', 'the temporary API exited before becoming ready');
    if (await ports.ready()) return;
    if (ports.now() >= deadline) throw new BackupError('api_start_failed', 'the temporary API did not become ready in time');
    await ports.sleep(API_READY_POLL_MS);
  }
}

export interface StoppablePorts {
  exited(): boolean;
  readonly exit: Promise<void>;
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;
  sleep(ms: number): Promise<void>;
}

export async function stopApi(ports: StoppablePorts, graceMs: number = API_STOP_GRACE_MS): Promise<void> {
  if (ports.exited()) return;
  ports.kill('SIGTERM');
  const timedOut = await Promise.race([ports.exit.then(() => false), ports.sleep(graceMs).then(() => true)]);
  if (!timedOut) return;
  ports.kill('SIGKILL');
  await ports.exit;
}
