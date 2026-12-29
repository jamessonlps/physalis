import { join } from 'node:path';
import { runEnvExample } from './command.ts';

process.exitCode = await runEnvExample(
  process.argv.slice(2),
  { print: (text) => process.stdout.write(text), printError: (text) => process.stderr.write(text) },
  join(import.meta.dirname, '..', '..', '..', '..', '.env.prod.example'),
);
