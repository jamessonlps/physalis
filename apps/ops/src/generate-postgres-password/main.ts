import { runGeneratePostgresPassword } from './command.ts';

process.exitCode = await runGeneratePostgresPassword(process.argv.slice(2), {
  print: (text) => process.stdout.write(text),
  printError: (text) => process.stderr.write(text),
});
