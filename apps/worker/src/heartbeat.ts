import { rename, stat, writeFile } from 'node:fs/promises';

export interface HeartbeatLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface HeartbeatOptions {
  readonly file: string;
  readonly intervalMs: number;
  readonly health: () => Promise<boolean>;
  readonly now: () => Date;
  readonly log: HeartbeatLog;
}

export interface Heartbeat {
  readonly beat: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export function startHeartbeat(options: HeartbeatOptions): Heartbeat {
  let writes = 0;
  const beat = async (): Promise<void> => {
    if (!(await options.health())) return;
    writes += 1;
    const temporary = `${options.file}.${String(process.pid)}.${String(writes)}.tmp`;
    try {
      await writeFile(temporary, options.now().toISOString());
      await rename(temporary, options.file);
    } catch {
      options.log.warn({}, 'failed to write the heartbeat');
    }
  };
  let pending = beat();
  const timer = setInterval(() => {
    pending = pending.then(beat);
  }, options.intervalMs);
  return {
    beat,
    stop: async () => {
      clearInterval(timer);
      await pending;
    },
  };
}

export async function isHeartbeatFresh(file: string, maxAgeMs: number, now: () => Date = () => new Date()): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(file);
    return now().getTime() - mtimeMs <= maxAgeMs;
  } catch {
    return false;
  }
}
