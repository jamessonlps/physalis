import { describe, expect, it } from 'vitest';
import { ConfigError } from '../errors.ts';
import { parseRecoverArgs, runRecoverNow, type RecoverOutcome } from './command.ts';

async function run(outcome: RecoverOutcome) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRecoverNow({ runRecover: () => Promise.resolve(outcome), print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

describe('recover arguments', () => {
  it('[ops:recover-arguments] no arguments: the most recent one, from the folder', () => {
    expect(parseRecoverArgs([])).toEqual({ fileName: null, destination: 'folder', subfolder: null });
  });

  it('[ops:recover-arguments] the requested file and the s3 destination, in both forms', () => {
    expect(parseRecoverArgs(['--file', 'physalis-manual-20261101T080000Z-ab12.phsbk', '--destination', 's3'])).toEqual({
      fileName: 'physalis-manual-20261101T080000Z-ab12.phsbk',
      destination: 's3',
      subfolder: null,
    });
    expect(parseRecoverArgs(['--destination=folder'])).toEqual({ fileName: null, destination: 'folder', subfolder: null });
  });

  it('[ops:recover-arguments] unknown argument, positional, without a value or invalid destination: ConfigError, without repeating the value', () => {
    for (const argv of [['--force'], ['file'], ['--file'], ['--destination', 'ftp://secret']]) {
      let error: unknown;
      try {
        parseRecoverArgs(argv);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).not.toContain('secret');
    }
  });
});

describe('recover command', () => {
  it('[ops:recover-command] succeeded: exits with 0 and says the file, the migrations and the attachments', async () => {
    expect(await run({ status: 'ok', fileName: 'physalis-daily-20261110T020000Z-ab12.phsbk', migrationsApplied: 2, objectsRestored: 3, objectsMissing: 0 })).toEqual({
      code: 0,
      out: 'Recovery complete from physalis-daily-20261110T020000Z-ab12.phsbk. Migrations applied: 2. Log in with the same password as before.\nAttachments restored: 3.\n',
      err: '',
    });
  });

  it('[ops:attachment-messages] attachments of the database without a copy in the backup come in as a warning and do not change the exit code', async () => {
    expect(await run({ status: 'ok', fileName: 'physalis-daily-20261110T020000Z-ab12.phsbk', migrationsApplied: 0, objectsRestored: 0, objectsMissing: 2 })).toEqual({
      code: 0,
      out: 'Recovery complete from physalis-daily-20261110T020000Z-ab12.phsbk. Migrations applied: 0. Log in with the same password as before.\nAttachments restored: 0.\nWarning: 2 attachments in the database have no copy in this backup; downloading them will fail.\n',
      err: '',
    });
  });

  it('[ops:recover-command] database with data: exits with 1 and says that nothing was changed', async () => {
    const result = await run({ status: 'failed', errorCode: 'database_not_empty', database: 'untouched' });

    expect(result.code).toBe(1);
    expect(result.err).toContain('database_not_empty');
    expect(result.err).toContain('nothing was changed');
  });

  it('[ops:recover-message-by-state] the sentence and the exit code of each database state', async () => {
    expect(await run({ status: 'failed', errorCode: 'tampered_file', database: 'untouched' })).toEqual({
      code: 1,
      out: '',
      err: 'The recovery failed (tampered_file). The database was not changed.\n',
    });
    expect(await run({ status: 'failed', errorCode: 'count_mismatch', database: 'recreated' })).toEqual({
      code: 1,
      out: '',
      err: 'The recovery failed (count_mismatch). The database was recreated empty; repeat the command.\n',
    });
    expect(await run({ status: 'failed', errorCode: 'pg_restore_failed', database: 'left_with_tables' })).toEqual({
      code: 1,
      out: '',
      err: 'The recovery failed (pg_restore_failed). The database kept its tables and could not be recreated on its own; recreate it empty before repeating the command.\n',
    });
  });

  it('[ops:recover-command] lock busy: exits with 3', async () => {
    expect(await run({ status: 'busy' })).toMatchObject({ code: 3, out: '' });
  });
});

describe('[ops:recover-subfolder] --subfolder and the several subfolders', () => {
  it('[ops:recover-subfolder] --subfolder accepts a relative path (normalized to NFC) only with the folder; empty, with .., absolute or with S3 is ConfigError', () => {
    expect(parseRecoverArgs(['--subfolder', 'Backups/2026'])).toEqual({ fileName: null, destination: 'folder', subfolder: 'Backups/2026' });
    expect(parseRecoverArgs(['--subfolder=cafe\u0301', '--destination', 'folder']).subfolder).toBe('caf\u00e9');
    for (const argv of [['--subfolder', ''], ['--subfolder', '../outside'], ['--subfolder', '/abs'], ['--subfolder', 'a/'], ['--subfolder', 'a', '--destination', 's3'], ['--subfolder']]) {
      expect(() => parseRecoverArgs(argv), argv.join(' ')).toThrow(ConfigError);
    }
  });

  it('[ops:recover-subfolder] the old --subpasta still selects the subfolder, the same way as --subfolder', () => {
    expect(parseRecoverArgs(['--subpasta', 'Backups/2026'])).toEqual(parseRecoverArgs(['--subfolder', 'Backups/2026']));
    expect(parseRecoverArgs(['--subpasta=cafe\u0301', '--destination', 'folder']).subfolder).toBe('caf\u00e9');
    for (const argv of [['--subpasta', ''], ['--subpasta', '../outside'], ['--subpasta', '/abs'], ['--subpasta', 'a', '--destination', 's3'], ['--subpasta']]) {
      expect(() => parseRecoverArgs(argv), argv.join(' ')).toThrow(ConfigError);
    }
  });

  it('[ops:recover-subfolder] the two names together are ConfigError, in any order', () => {
    expect(() => parseRecoverArgs(['--subfolder', 'a', '--subpasta', 'b'])).toThrow(ConfigError);
    expect(() => parseRecoverArgs(['--subpasta', 'b', '--subfolder', 'a'])).toThrow('Use only --subfolder');
  });

  it('[ops:recover-subfolder] the subfolder with S3 names --subfolder in the error, and the usage shows only --subfolder', () => {
    expect(() => parseRecoverArgs(['--subfolder', 'a', '--destination', 's3'])).toThrow('--subfolder only applies to the folder destination.');
    expect(() => parseRecoverArgs(['--subpasta', 'a', '--destination', 's3'])).toThrow('--subpasta only applies to the folder destination.');
    expect(() => parseRecoverArgs(['--force'])).toThrow('Usage: recover [--file <file name>] [--destination folder|s3] [--subfolder <path relative to the root>].');
    expect(() => parseRecoverArgs(['--force'])).not.toThrow(/subpasta/);
  });

  it('[ops:recover-subfolder] backup in several subfolders: exits with 1, lists the subfolders and asks for --subfolder, without saying it restored', async () => {
    const result = await run({ status: 'ambiguous', subfolders: ['2025', 'Physalis backups'] });

    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toBe(
      'The backups root has no backup, but 2 subfolders have one:\n  - 2025\n  - Physalis backups\nChoose one and repeat the command with --subfolder <subfolder> (pnpm run prod:recover -- --subfolder <subfolder>). Nothing was changed.\n',
    );
  });
});
