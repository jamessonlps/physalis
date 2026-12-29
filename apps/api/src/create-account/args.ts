export interface CreateAccountArgs {
  readonly email: string;
  readonly displayName: string;
  readonly workspaceName: string;
  readonly passwordFromStdin: boolean;
}

export const USAGE =
  'Usage: pnpm run api:create-account --email <email> --name <name> --workspace <workspace name> [--password-stdin]\n';

export type ParsedArgs = { readonly ok: true; readonly args: CreateAccountArgs } | { readonly ok: false; readonly message: string };

const VALUE_FLAGS = { '--email': 'email', '--name': 'displayName', '--workspace': 'workspaceName' } as const;
const FLAG_NAMES = { email: '--email', displayName: '--name', workspaceName: '--workspace' } as const;
const RENAMED_FLAGS: ReadonlyMap<string, string> = new Map([['--nome', '--name'], ['--senha-stdin', '--password-stdin']]);

export function parseCreateAccountArgs(argv: readonly string[]): ParsedArgs {
  const rest = argv[0] === '--' ? argv.slice(1) : argv;
  const values: Partial<Record<keyof typeof FLAG_NAMES, string>> = {};
  let passwordFromStdin = false;
  const queue = [...rest];
  for (let flag = queue.shift(); flag !== undefined; flag = queue.shift()) {
    if (flag === '--password-stdin') {
      passwordFromStdin = true;
      continue;
    }
    if (flag !== '--email' && flag !== '--name' && flag !== '--workspace') {
      const renamedTo = RENAMED_FLAGS.get(flag);
      return { ok: false, message: renamedTo === undefined ? `Unknown argument: ${flag}` : `Unknown argument: ${flag} (renamed to ${renamedTo})` };
    }
    const key = VALUE_FLAGS[flag];
    const value = queue.shift();
    if (value === undefined || value.startsWith('--')) return { ok: false, message: `The value of ${flag} is missing.` };
    if (values[key] !== undefined) return { ok: false, message: `${flag} was given more than once.` };
    values[key] = value;
  }
  const { email, displayName, workspaceName } = values;
  if (email === undefined) return { ok: false, message: `${FLAG_NAMES.email} is missing.` };
  if (displayName === undefined) return { ok: false, message: `${FLAG_NAMES.displayName} is missing.` };
  if (workspaceName === undefined) return { ok: false, message: `${FLAG_NAMES.workspaceName} is missing.` };
  return { ok: true, args: { email, displayName, workspaceName, passwordFromStdin } };
}
