import { openCore } from '@physalis/core';
import { readEnv } from '../src/platform/env.ts';
import { runSetPassword } from '../src/cli/set-password-command.ts';

const opened = openCore(readEnv(process.env).databaseUrl, { max: 1 });
try {
  const { stdin, stdout, argv } = process;
  process.exitCode = await runSetPassword({ core: opened.core, argv: argv.slice(2), input: stdin, output: stdout, now: new Date() });
} finally {
  await opened.close();
}
