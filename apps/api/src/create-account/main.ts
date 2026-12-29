import { openCore } from '@physalis/core';
import { readEnv } from '../platform/env.ts';
import { runCreateAccount } from './command.ts';

const opened = openCore(readEnv(process.env).databaseUrl, { max: 1 });
try {
  const { stdin, stdout, argv } = process;
  process.exitCode = await runCreateAccount({ core: opened.core, argv: argv.slice(2), input: stdin, output: stdout });
} finally {
  await opened.close();
}
