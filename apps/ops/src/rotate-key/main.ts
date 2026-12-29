import { createLogger, startTelemetry } from '@physalis/telemetry';
import { openRotationContext } from '../adapters/context.ts';
import { runRotateKey } from '../adapters/rotate-key.ts';
import { readRotateConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { rotateKeyUsageError, runRotateKeyNow } from './command.ts';

try {
  const usage = rotateKeyUsageError(process.argv.slice(2));
  if (usage !== null) {
    process.stderr.write(usage);
    process.exitCode = 2;
  } else {
    const config = readRotateConfig(process.env);
    const telemetry = startTelemetry(config.telemetry);
    const controller = new AbortController();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { controller.abort(); });
    const opened = await openRotationContext(config, createLogger({ destination: process.stderr }));
    try {
      process.exitCode = await runRotateKeyNow({
        runRotateKey: () => runRotateKey(opened.context, { newMasterKey: opened.newMasterKey, signal: controller.signal }),
        print: (text) => process.stdout.write(text),
        printError: (text) => process.stderr.write(text),
      });
    } finally {
      await opened.close();
      await telemetry.shutdown();
    }
  }
} catch (error) {
  console.error(fatalMessage(error));
  process.exitCode = 1;
}
