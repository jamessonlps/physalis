import { createLogger, startTelemetry } from '@physalis/telemetry';
import { openOpsContext } from '../adapters/context.ts';
import { runRestoreDrill } from '../adapters/restore-drill.ts';
import { readOpsConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { runRestoreDrillNow } from './command.ts';

try {
  const config = readOpsConfig(process.env);
  const telemetry = startTelemetry(config.telemetry);
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { controller.abort(); });
  const opened = await openOpsContext(config, createLogger({ destination: process.stderr }));
  try {
    process.exitCode = await runRestoreDrillNow({
      runRestoreDrill: () => runRestoreDrill(opened.context, { trigger: 'manual', signal: controller.signal }),
      print: (text) => process.stdout.write(text),
      printError: (text) => process.stderr.write(text),
    });
  } finally {
    await opened.close();
    await telemetry.shutdown();
  }
} catch (error) {
  console.error(fatalMessage(error));
  process.exitCode = 1;
}
