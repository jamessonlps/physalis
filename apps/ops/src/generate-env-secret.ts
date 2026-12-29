import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fillEnvValues, valueOf } from './env-file.ts';

export interface GenerateEnvSecretIo {
  print(text: string): void;
  printError(text: string): void;
}

export interface EnvSecretSpec {
  readonly name: string;
  readonly label: string;
  readonly usage: string;
  readonly comment: readonly string[];
  generate(): string;
}

function nodeCode(error: unknown): string {
  return String(Reflect.get(Object(error), 'code'));
}

export async function runGenerateEnvSecret(argv: readonly string[], io: GenerateEnvSecretIo, spec: EnvSecretSpec): Promise<number> {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const [target, ...extra] = args;
  if (target === undefined || extra.length > 0) {
    io.printError(spec.usage);
    return 2;
  }
  const path = resolve(target);
  try {
    const content = await readFile(path, 'utf8');
    if (valueOf(content, spec.name) !== '') {
      io.print(`The ${spec.label} already exists in ${path} (${spec.name}): kept, nothing was written.\n`);
      return 0;
    }
    await writeFile(path, fillEnvValues(content, [{ name: spec.name, value: spec.generate() }], spec.comment));
    io.print(`The ${spec.label} was generated and written to ${path}: ${spec.name}.\nThe value is not printed here or sent to any log.\n`);
    return 0;
  } catch (error) {
    io.printError(`Could not read or write the ${spec.label} at ${path} (${nodeCode(error)}).\n`);
    return 1;
  }
}
