import { openBackupOps } from '@physalis/core';
import { readDatabaseConfig } from '../config.ts';
import { fatalMessage } from '../errors.ts';
import { runStatus } from './command.ts';

try {
  const opened = openBackupOps(readDatabaseConfig(process.env).url);
  try {
    process.exitCode = await runStatus({
      readState: () => opened.ops.readBackupStateForOps(new Date()),
      print: (text) => process.stdout.write(text),
    });
  } finally {
    await opened.close();
  }
} catch (error) {
  console.error(fatalMessage(error));
  process.exitCode = 1;
}
