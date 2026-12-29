import { readHeartbeatEnv } from '../env.ts';
import { isHeartbeatFresh } from '../heartbeat.ts';

export const HEARTBEAT_TOLERANCE_INTERVALS = 3;

export async function runHealthCheck(
  env: Readonly<Record<string, string | undefined>>,
  report: (message: string) => void,
  now: () => Date = () => new Date(),
): Promise<number> {
  try {
    const { file, intervalSeconds } = readHeartbeatEnv(env);
    if (file === undefined) {
      report('WORKER_HEARTBEAT_FILE is not set: there is no heartbeat to check');
      return 1;
    }
    if (await isHeartbeatFresh(file, HEARTBEAT_TOLERANCE_INTERVALS * intervalSeconds * 1000, now)) return 0;
    report('the worker heartbeat is stale or missing');
    return 1;
  } catch (error) {
    report(String(error));
    return 1;
  }
}
