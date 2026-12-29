import { validation, UserId, WorkspaceId, ActorId, forbidden } from '@physalis/contracts';
import { DomainFailure, type ApiCore, type CreateAccountResult } from '@physalis/core';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createFakeCore } from '../../test-kit/fake-core.ts';
import { runCreateAccount } from './command.ts';

const PASSWORD = 'a-very-long-password-123';
const REQUIRED = ['--email', 'Person@Example.test', '--name', 'Test Person', '--workspace', 'Home'];
const CREATED: CreateAccountResult = {
  userId: UserId.parse('019a0000-0000-7000-8000-00000000a001'),
  email: 'person@example.test',
  workspaceId: WorkspaceId.parse('019a0000-0000-7000-8000-00000000a002'),
  actorId: ActorId.parse('019a0000-0000-7000-8000-00000000a003'),
};

async function run(options: { argv?: string[]; typed?: string; createAccount?: ApiCore['createAccount'] }) {
  const input = new PassThrough();
  input.end(options.typed ?? `${PASSWORD}\n${PASSWORD}\n`);
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk));
  const createAccount = vi.fn<ApiCore['createAccount']>(options.createAccount ?? (() => Promise.resolve(CREATED)));
  const code = await runCreateAccount({ core: createFakeCore({ createAccount }), argv: options.argv ?? REQUIRED, input, output });
  return { code, createAccount, text: Buffer.concat(chunks).toString('utf8') };
}

describe('api:create-account', () => {
  it('[api:create-account-cli] reads the password twice, creates through the core and prints only the email and the workspace id', async () => {
    const { code, createAccount, text } = await run({});

    expect(code).toBe(0);
    expect(createAccount).toHaveBeenCalledExactlyOnceWith({ email: 'Person@Example.test', displayName: 'Test Person', workspaceName: 'Home', password: PASSWORD });
    expect(text).toContain('Account created.');
    expect(text).toContain(`E-mail: ${CREATED.email}`);
    expect(text).toContain(`Workspace: ${CREATED.workspaceId}`);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(CREATED.userId);
    expect(text).not.toContain(CREATED.actorId);
  });

  it('[api:create-account-cli] with a leading `--` it works the same way', async () => {
    const { code, createAccount } = await run({ argv: ['--', ...REQUIRED] });

    expect(code).toBe(0);
    expect(createAccount).toHaveBeenCalledOnce();
  });

  it.each([
    ['--nome', '--name', ['--email', 'Person@Example.test', '--nome', 'Test Person', '--workspace', 'Home', '--password-stdin']],
    ['--senha-stdin', '--password-stdin', [...REQUIRED, '--senha-stdin']],
  ])('[api:create-account-cli] the renamed flag %s is refused with the hint %s: nothing is created and the password is not read', async (oldFlag, newFlag, argv) => {
    const { code, createAccount, text } = await run({ argv, typed: `${PASSWORD}\n` });

    expect(code).toBe(1);
    expect(createAccount).not.toHaveBeenCalled();
    expect(text).toContain(`Unknown argument: ${oldFlag} (renamed to ${newFlag})`);
    expect(text).toContain('Usage: pnpm run api:create-account --email <email> --name <name> --workspace <workspace name> [--password-stdin]');
    expect(text).not.toContain('Password:');
  });

  it('[api:create-account-cli] two different passwords are refused, without calling the core or writing the password', async () => {
    const { code, createAccount, text } = await run({ typed: `${PASSWORD}\nanother-very-long-password\n` });

    expect(code).toBe(1);
    expect(createAccount).not.toHaveBeenCalled();
    expect(text).toContain('The passwords differ.');
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain('another-password');
  });

  it('[api:create-account-cli] a missing argument shows the message and the usage, without reading a password or calling the core', async () => {
    const { code, createAccount, text } = await run({ argv: ['--email', 'a@b.test'] });

    expect(code).toBe(1);
    expect(createAccount).not.toHaveBeenCalled();
    expect(text).toContain('--name is missing.');
    expect(text).toContain('Usage: pnpm run api:create-account --email <email> --name <name> --workspace <workspace name>');
    expect(text).not.toContain('Password:');
  });

  it.each([
    ['an email that already has an account', validation([{ path: ['email'], code: 'email_taken' }]), 'An account with that email already exists.'],
    ['a password outside the rule', validation([{ path: ['password'], code: 'too_small' }]), 'The password must have 12 to 1024 characters.'],
    ['an invalid email', validation([{ path: ['email'], code: 'invalid_format' }]), 'The email is invalid.'],
    ['an invalid name', validation([{ path: ['displayName'], code: 'too_small' }]), 'The name is invalid: use 1 to 200 characters, with no space at the start or end.'],
    ['an invalid workspace', validation([{ path: ['workspaceName'], code: 'too_big' }]), 'The workspace name is invalid: use 1 to 200 characters, with no space at the start or end.'],
  ])('[api:create-account-cli] %s: message in English, exit 1 and no value from the request in the output', async (_name, error, message) => {
    const { code, text } = await run({ createAccount: () => Promise.reject(new DomainFailure(error)) });

    expect(code).toBe(1);
    expect(text).toContain(message);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain('Person@Example.test');
  });

  it('[api:create-account-cli] an error that is not a validation error goes on as it is, so the entry point fails loudly', async () => {
    await expect(run({ createAccount: () => Promise.reject(new DomainFailure(forbidden())) })).rejects.toBeInstanceOf(DomainFailure);
    await expect(run({ createAccount: () => Promise.reject(new Error('database down')) })).rejects.toThrow('database down');
  });

  it('[api:create-account-password-stdin] --password-stdin reads one line, does not ask or repeat, and the output carries only the result', async () => {
    const { code, createAccount, text } = await run({ argv: [...REQUIRED, '--password-stdin'], typed: `${PASSWORD}\nleftover-that-is-not-read\n` });

    expect(code).toBe(0);
    expect(createAccount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: PASSWORD }));
    expect(text).toBe(`Account created.\nE-mail: ${CREATED.email}\nWorkspace: ${CREATED.workspaceId}\n`);
  });

  it('[api:create-account-password-stdin] empty input, or input with no line, is refused without calling the core', async () => {
    for (const typed of ['', '\n']) {
      const { code, createAccount, text } = await run({ argv: [...REQUIRED, '--password-stdin'], typed });

      expect(code).toBe(1);
      expect(createAccount).not.toHaveBeenCalled();
      expect(text).toBe('The password did not come on standard input.\n');
    }
  });

  it('[api:create-account-password-stdin] the short password read from the standard input is refused by the core, with the rule\'s message', async () => {
    const { code, text } = await run({
      argv: [...REQUIRED, '--password-stdin'],
      typed: 'short\n',
      createAccount: () => Promise.reject(new DomainFailure(validation([{ path: ['password'], code: 'too_small' }]))),
    });

    expect(code).toBe(1);
    expect(text).toBe('The password must have 12 to 1024 characters.\n');
  });
});
