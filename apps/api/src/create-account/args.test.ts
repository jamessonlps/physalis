import { describe, expect, it } from 'vitest';
import { parseCreateAccountArgs } from './args.ts';

const REQUIRED = ['--email', 'person@example.test', '--name', 'Test Person', '--workspace', 'Home'];
const PARSED = { email: 'person@example.test', displayName: 'Test Person', workspaceName: 'Home', passwordFromStdin: false };

describe('arguments of api:create-account', () => {
  it('[api:create-account-cli] reads email, name and workspace, in any order', () => {
    expect(parseCreateAccountArgs(REQUIRED)).toEqual({ ok: true, args: PARSED });
    expect(parseCreateAccountArgs(['--workspace', 'Home', '--name', 'Test Person', '--email', 'person@example.test'])).toEqual({ ok: true, args: PARSED });
  });

  it('[api:create-account-cli] ignores a leading `--`, which pnpm 12 passes on to the script, and only the leading one', () => {
    expect(parseCreateAccountArgs(['--', ...REQUIRED])).toEqual({ ok: true, args: PARSED });
    expect(parseCreateAccountArgs([...REQUIRED, '--'])).toEqual({ ok: false, message: 'Unknown argument: --' });
  });

  it('[api:create-account-password-stdin] --password-stdin turns on reading the password from the standard input', () => {
    expect(parseCreateAccountArgs([...REQUIRED, '--password-stdin'])).toEqual({ ok: true, args: { ...PARSED, passwordFromStdin: true } });
    expect(parseCreateAccountArgs(['--password-stdin', ...REQUIRED])).toEqual({ ok: true, args: { ...PARSED, passwordFromStdin: true } });
  });

  it.each([
    ['--nome', '--name', ['--email', 'a@b.test', '--nome', 'A', '--workspace', 'B']],
    ['--senha-stdin', '--password-stdin', [...REQUIRED, '--senha-stdin']],
  ])('[api:create-account-cli] the renamed flag %s is refused with the hint %s', (oldFlag, newFlag, argv) => {
    expect(parseCreateAccountArgs(argv)).toEqual({ ok: false, message: `Unknown argument: ${oldFlag} (renamed to ${newFlag})` });
  });

  it.each([
    ['missing email', ['--name', 'A', '--workspace', 'B'], '--email is missing.'],
    ['missing name', ['--email', 'a@b.test', '--workspace', 'B'], '--name is missing.'],
    ['missing workspace', ['--email', 'a@b.test', '--name', 'A'], '--workspace is missing.'],
    ['no arguments', [], '--email is missing.'],
    ['option without a value at the end', ['--email'], 'The value of --email is missing.'],
    ['option followed by another option', ['--email', '--name', 'A', '--workspace', 'B'], 'The value of --email is missing.'],
    ['repeated option', [...REQUIRED, '--name', 'Other'], '--name was given more than once.'],
    ['unknown option', [...REQUIRED, '--password', 'x'], 'Unknown argument: --password'],
    ['stray argument', ['person@example.test'], 'Unknown argument: person@example.test'],
  ])('[api:create-account-cli] %s is refused with the message in English', (_name, argv, message) => {
    expect(parseCreateAccountArgs(argv)).toEqual({ ok: false, message });
  });
});
