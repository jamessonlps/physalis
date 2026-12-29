import type { ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { Writable, type Readable } from 'node:stream';
import { createSecretReader } from '../cli/read-secret.ts';
import { parseCreateAccountArgs, USAGE } from './args.ts';

export interface CreateAccountIo {
  readonly core: Pick<ApiCore, 'createAccount'>;
  readonly argv: readonly string[];
  readonly input: Readable;
  readonly output: Writable;
}

function silent(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
}

function messageOf(issues: readonly ValidationIssue[]): string {
  const fields = issues.map((issue) => issue.path[0]);
  if (issues.some((issue) => issue.code === 'email_taken')) return 'An account with that email already exists.';
  if (fields.includes('password')) return 'The password must have 12 to 1024 characters.';
  if (fields.includes('email')) return 'The email is invalid.';
  if (fields.includes('displayName')) return 'The name is invalid: use 1 to 200 characters, with no space at the start or end.';
  return 'The workspace name is invalid: use 1 to 200 characters, with no space at the start or end.';
}

async function readPassword(io: CreateAccountIo, fromStdin: boolean): Promise<string | null> {
  const reader = createSecretReader(io.input, fromStdin ? silent() : io.output);
  try {
    const password = await reader.ask('Password: ');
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

export async function runCreateAccount(io: CreateAccountIo): Promise<number> {
  const parsed = parseCreateAccountArgs(io.argv);
  if (!parsed.ok) {
    io.output.write(`${parsed.message}\n${USAGE}`);
    return 1;
  }
  const { email, displayName, workspaceName, passwordFromStdin } = parsed.args;
  const password = await readPassword(io, passwordFromStdin);
  if (password === null) return 1;
  try {
    const account = await io.core.createAccount({ email, displayName, workspaceName, password });
    io.output.write(`Account created.\nE-mail: ${account.email}\nWorkspace: ${account.workspaceId}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof DomainFailure) || error.error.kind !== 'validation') throw error;
    io.output.write(`${messageOf(error.error.issues)}\n`);
    return 1;
  }
}
