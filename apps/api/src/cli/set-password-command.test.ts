import { validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { parseSetPasswordArgs, runSetPassword } from './set-password-command.ts';

const NOW = new Date('2026-11-06T12:00:00.000Z');
const PASSWORD = 'a-new-very-long-password';
const REVOKED = { sessions: 2, mcpTokens: 1, agentSessions: 3 };

async function run(options: { argv?: string[]; typed?: string; setPassword?: Core['setPassword'] }) {
  const input = new PassThrough();
  input.end(options.typed ?? `${PASSWORD}\n${PASSWORD}\n`);
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk));
  const setPassword = vi.fn<Core['setPassword']>(options.setPassword ?? (() => Promise.resolve(REVOKED)));
  const code = await runSetPassword({ core: { setPassword }, argv: options.argv ?? ['dev@physalis.local'], input, output, now: NOW });
  return { code, setPassword, text: Buffer.concat(chunks).toString('utf8') };
}

describe('[api:password-cli-credentials] api:set-password', () => {
  it('[api:password-cli-credentials] reads the password twice, writes through the core and prints the counts, never the password', async () => {
    const { code, setPassword, text } = await run({});

    expect(code).toBe(0);
    expect(setPassword).toHaveBeenCalledWith('dev@physalis.local', PASSWORD, NOW, { keepTokens: false });
    expect(text).toContain('Password set. 2 login sessions ended, 1 MCP token revoked and 3 agent sessions ended.');
    expect(text).not.toContain(PASSWORD);
  });

  it('[api:password-cli-credentials] --password-stdin reads a single line, without asking or repeating; pnpm\'s `--` is ignored', async () => {
    const { code, setPassword, text } = await run({
      argv: ['--', 'dev@physalis.local', '--password-stdin'],
      typed: `${PASSWORD}\n`,
      setPassword: () => Promise.resolve({ sessions: 1, mcpTokens: 0, agentSessions: 1 }),
    });

    expect(code).toBe(0);
    expect(setPassword).toHaveBeenCalledWith('dev@physalis.local', PASSWORD, NOW, { keepTokens: false });
    expect(text).toBe('Password set. 1 login session ended, 0 MCP tokens revoked and 1 agent session ended.\n');
  });

  it('[api:password-cli-credentials] --keep-tokens reaches the core, and the output says the tokens remain', async () => {
    const { code, setPassword, text } = await run({
      argv: ['--keep-tokens', 'dev@physalis.local', '--password-stdin'],
      typed: `${PASSWORD}\n`,
      setPassword: () => Promise.resolve({ sessions: 4, mcpTokens: 0, agentSessions: 0 }),
    });

    expect(code).toBe(0);
    expect(setPassword).toHaveBeenCalledWith('dev@physalis.local', PASSWORD, NOW, { keepTokens: true });
    expect(text).toBe('Password set. 4 login sessions ended; the MCP tokens and the agent sessions remain.\n');
  });

  it('[api:password-cli-credentials] with --password-stdin and empty input, it exits with 1 without calling the core', async () => {
    const { code, setPassword, text } = await run({ argv: ['dev@physalis.local', '--password-stdin'], typed: '' });

    expect(code).toBe(1);
    expect(text).toBe('The password did not come on standard input.\n');
    expect(setPassword).not.toHaveBeenCalled();
  });

  it('[api:password-cli-credentials] wrong arguments show the usage and do not read a password or call the core', async () => {
    for (const [argv, message] of [
      [[], 'The email is missing.'],
      [['--', '--password-stdin'], 'The email is missing.'],
      [['dev@physalis.local', '--no-tokens'], 'Unknown argument: --no-tokens'],
      [['a@example.test', 'b@example.test'], 'Give a single email.'],
    ] as const) {
      const { code, setPassword, text } = await run({ argv: [...argv] });
      expect(code).toBe(1);
      expect(text).toBe(`${message}\nUsage: pnpm run api:set-password <email> [--keep-tokens] [--password-stdin]\n`);
      expect(setPassword).not.toHaveBeenCalled();
    }
    expect(parseSetPasswordArgs(['x@example.test'])).toEqual({ ok: true, args: { email: 'x@example.test', keepTokens: false, passwordFromStdin: false } });
  });

  it.each([
    ['--manter-tokens', '--keep-tokens'],
    ['--senha-stdin', '--password-stdin'],
  ])('[api:password-cli-credentials] the renamed flag %s is refused with the hint %s, before reading the password or calling the core', async (oldFlag, newFlag) => {
    const { code, setPassword, text } = await run({ argv: ['dev@physalis.local', oldFlag], typed: `${PASSWORD}\n${PASSWORD}\n` });

    expect(code).toBe(1);
    expect(text).toBe(`Unknown argument: ${oldFlag} (renamed to ${newFlag})\nUsage: pnpm run api:set-password <email> [--keep-tokens] [--password-stdin]\n`);
    expect(setPassword).not.toHaveBeenCalled();
    expect(parseSetPasswordArgs(['dev@physalis.local', oldFlag])).toEqual({ ok: false, message: `Unknown argument: ${oldFlag} (renamed to ${newFlag})` });
  });

  it('[api:password-cli-credentials] different passwords in the two readings: it exits with 1 without writing', async () => {
    const { code, setPassword, text } = await run({ typed: `${PASSWORD}\nanother-very-long-password\n` });

    expect(code).toBe(1);
    expect(text).toContain('The passwords differ.');
    expect(setPassword).not.toHaveBeenCalled();
  });

  it('[api:password-cli-credentials] an unknown email exits with 1 and warns', async () => {
    const { code, text } = await run({ argv: ['--password-stdin', 'nobody@example.test'], typed: `${PASSWORD}\n`, setPassword: () => Promise.resolve(null) });

    expect(code).toBe(1);
    expect(text).toBe('No user has that email.\n');
  });

  it('[api:password-cli-credentials] a password outside the rule: it exits with 1 and explains the length, without repeating the password', async () => {
    const { code, text } = await run({
      typed: 'short\nshort\n',
      setPassword: () => Promise.reject(new DomainFailure(validation([{ path: ['password'], code: 'too_small' }]))),
    });

    expect(code).toBe(1);
    expect(text).toContain('the password must have 12 to 1024 characters');
    expect(text).not.toContain('short');
  });

  it('[api:password-cli-credentials] an error that is not a domain error (database down) is not swallowed', async () => {
    await expect(run({ setPassword: () => Promise.reject(new Error('database down')) })).rejects.toThrow('database down');
  });
});
