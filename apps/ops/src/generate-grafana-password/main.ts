import { runGenerateGrafanaPassword } from './command.ts';

process.exitCode = await runGenerateGrafanaPassword(process.argv.slice(2), {
  print: (text) => process.stdout.write(text),
  printError: (text) => process.stderr.write(text),
});
