import { createLogger, startTelemetry } from '@physalis/telemetry';
import { openOpsContext } from '../adapters/context.ts';
import { startScheduler } from '../adapters/scheduler.ts';
import { readOpsConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { registerBackupLastSuccess } from '../metrics.ts';

const STOP_LIMIT_MS = 18_000;

try {
  const config = readOpsConfig(process.env);
  const telemetry = startTelemetry(config.telemetry);
  registerBackupLastSuccess();
  const log = createLogger();
  const opened = await openOpsContext(config, log);
  const scheduler = await startScheduler(opened.context);
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down the scheduler');
    setTimeout(() => process.exit(1), STOP_LIMIT_MS).unref();
    void scheduler
      .stop()
      .then(() => opened.close())
      .then(() => telemetry.shutdown())
      .then(() => process.exit(0));
  };
  process.on('SIGTERM', () => { shutdown('SIGTERM'); });
  process.on('SIGINT', () => { shutdown('SIGINT'); });
} catch (error) {
  console.error(fatalMessage(error));
  process.exitCode = 1;
}
