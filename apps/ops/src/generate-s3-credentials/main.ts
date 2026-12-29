import { runGenerateS3Credentials } from './command.ts';

process.exitCode = await runGenerateS3Credentials(process.argv.slice(2), {
  print: (text) => process.stdout.write(text),
  printError: (text) => process.stderr.write(text),
});
