import { generateMasterKey, MasterKeyExistsError } from '@physalis/backup';
import { resolve } from 'node:path';

export const USAGE = 'Usage: pnpm run ops:generate-key <path of the key file>\n';

export interface GenerateKeyIo {
  print(text: string): void;
  printError(text: string): void;
}

function nodeCode(error: unknown): string {
  return String(Reflect.get(Object(error), 'code'));
}

export async function runGenerateKey(argv: readonly string[], io: GenerateKeyIo): Promise<number> {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const [target, ...extra] = args;
  if (target === undefined || extra.length > 0) {
    io.printError(USAGE);
    return 2;
  }
  const path = resolve(target);
  try {
    await generateMasterKey(path);
  } catch (error) {
    io.printError(
      error instanceof MasterKeyExistsError
        ? `A file already exists at ${path}: the key was not overwritten.\n`
        : `Could not create the key at ${path} (${nodeCode(error)}).\n`,
    );
    return 1;
  }
  io.print(
    [
      `Master key created at ${path} (mode 0600, only your user can read it).`,
      '',
      'Keep a copy in your password manager now: without this key, no backup can be opened, and there is no way to recover it.',
      `To read the key and copy it: cat ${path}`,
      'The key is not printed here or sent to any log.',
      '',
    ].join('\n'),
  );
  return 0;
}
