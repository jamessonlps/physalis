import { createLogger, startTelemetry } from '@physalis/telemetry';
import { openBaseContext } from '../adapters/context.ts';
import { runRecover } from '../adapters/recover.ts';
import { readRecoverConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { parseRecoverArgs, runRecoverNow, type RecoverOutcome } from './command.ts';
import { locateRecoverSource } from './folder.ts';

try {
  const args = parseRecoverArgs(process.argv.slice(2));
  const config = readRecoverConfig(process.env, args.destination);
  const telemetry = startTelemetry(config.base.telemetry);
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { controller.abort(); });
  const opened = await openBaseContext(config.base, createLogger({ destination: process.stderr }));
  try {
    process.exitCode = await runRecoverNow({
      runRecover: async (): Promise<RecoverOutcome> => {
        const located = await locateRecoverSource(config.source, { subfolder: args.subfolder, fileName: args.fileName });
        if (located.kind === 'ambiguous') return { status: 'ambiguous', subfolders: located.subfolders };
        if (located.kind === 'failed') return { status: 'failed', errorCode: located.errorCode, database: 'untouched' };
        return runRecover(opened.context, { source: located.source, fileName: args.fileName, signal: controller.signal });
      },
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
