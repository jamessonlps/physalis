import type { RevokedCredentials } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { Writable, type Readable } from 'node:stream';
import { createSecretReader } from './read-secret.ts';

export interface SetPasswordIo {
  readonly core: Pick<Core, 'setPassword'>;
  readonly argv: readonly string[];
  readonly input: Readable;
  readonly output: Writable;
  readonly now: Date;
}

export const SET_PASSWORD_USAGE = 'Usage: pnpm run api:set-password <email> [--keep-tokens] [--password-stdin]\n';

interface SetPasswordArgs {
  readonly email: string;
  readonly keepTokens: boolean;
  readonly passwordFromStdin: boolean;
}

const RENAMED_FLAGS: ReadonlyMap<string, string> = new Map([['--manter-tokens', '--keep-tokens'], ['--senha-stdin', '--password-stdin']]);

type ParsedArgs = { readonly ok: true; readonly args: SetPasswordArgs } | { readonly ok: false; readonly message: string };

export function parseSetPasswordArgs(argv: readonly string[]): ParsedArgs {
  const rest = argv[0] === '--' ? argv.slice(1) : argv;
  let email: string | undefined;
  let keepTokens = false;
  let passwordFromStdin = false;
  for (const arg of rest) {
    if (arg === '--keep-tokens') keepTokens = true;
    else if (arg === '--password-stdin') passwordFromStdin = true;
    else if (arg.startsWith('--')) {
      const renamedTo = RENAMED_FLAGS.get(arg);
      return { ok: false, message: renamedTo === undefined ? `Unknown argument: ${arg}` : `Unknown argument: ${arg} (renamed to ${renamedTo})` };
    }
    else if (email === undefined) email = arg;
    else return { ok: false, message: 'Give a single email.' };
  }
  if (email === undefined) return { ok: false, message: 'The email is missing.' };
  return { ok: true, args: { email, keepTokens, passwordFromStdin } };
}

function silent(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

async function readPassword(io: SetPasswordIo, fromStdin: boolean): Promise<string | null> {
  const reader = createSecretReader(io.input, fromStdin ? silent() : io.output);
  try {
    const password = await reader.ask('New password: ');
    if (fromStdin) {
      if (password !== '') return password;
      io.output.write('The password did not come on standard input.\n');
      return null;
    }
    if (password === (await reader.ask('Repeat the password: '))) return password;
    io.output.write('The passwords differ.\n');
    return null;
  } finally {
    reader.close();
  }
}

function count(value: number, singular: string, plural: string): string {
  return `${String(value)} ${value === 1 ? singular : plural}`;
}

function summaryOf(revoked: RevokedCredentials, keepTokens: boolean): string {
  const sessions = count(revoked.sessions, 'login session ended', 'login sessions ended');
  if (keepTokens) return `Password set. ${sessions}; the MCP tokens and the agent sessions remain.\n`;
  const tokens = count(revoked.mcpTokens, 'MCP token revoked', 'MCP tokens revoked');
  const agents = count(revoked.agentSessions, 'agent session ended', 'agent sessions ended');
  return `Password set. ${sessions}, ${tokens} and ${agents}.\n`;
}

export async function runSetPassword(io: SetPasswordIo): Promise<number> {
  const parsed = parseSetPasswordArgs(io.argv);
  if (!parsed.ok) {
    io.output.write(`${parsed.message}\n${SET_PASSWORD_USAGE}`);
    return 1;
  }
  const { email, keepTokens, passwordFromStdin } = parsed.args;
  const password = await readPassword(io, passwordFromStdin);
  if (password === null) return 1;
  try {
    const revoked = await io.core.setPassword(email, password, io.now, { keepTokens });
    if (revoked === null) {
      io.output.write('No user has that email.\n');
      return 1;
    }
    io.output.write(summaryOf(revoked, keepTokens));
    return 0;
  } catch (error) {
    if (!(error instanceof DomainFailure)) throw error;
    io.output.write('Invalid password or email: the password must have 12 to 1024 characters.\n');
    return 1;
  }
}
