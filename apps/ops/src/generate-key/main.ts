import { runGenerateKey } from './command.ts';

process.exitCode = await runGenerateKey(process.argv.slice(2), {
  print: (text) => process.stdout.write(text),
  printError: (text) => process.stderr.write(text),
});
