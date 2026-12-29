import { createLogger, startTelemetry } from '@physalis/telemetry';
import { openOpsContext } from '../adapters/context.ts';
import { migrateWithBackup } from '../adapters/migrate.ts';
import { readOpsConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { describeMigration } from './command.ts';

try {
  const config = readOpsConfig(process.env);
  const telemetry = startTelemetry(config.telemetry);
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { controller.abort(); });
  const opened = await openOpsContext(config, createLogger({ destination: process.stderr }));
  try {
    const report = describeMigration(await migrateWithBackup(opened.context, controller.signal));
    (report.exitCode === 0 ? process.stdout : process.stderr).write(report.message);
    process.exitCode = report.exitCode;
  } finally {
    await opened.close();
    await telemetry.shutdown();
  }
} catch (error) {
  console.error(fatalMessage(error));
  process.exitCode = 1;
}
