import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_BLOCKED_LISTED, rotateKeyUsageError, runRotateKeyNow, USAGE, type RotateKeyOutcome } from './command.ts';

const KEY_TEXT = randomBytes(32).toString('base64');

async function run(outcome: RotateKeyOutcome): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runRotateKeyNow({
    runRotateKey: () => Promise.resolve(outcome),
    print: (text) => {
      out += text;
    },
    printError: (text) => {
      err += text;
    },
  });
  expect(`${out}${err}`).not.toContain(KEY_TEXT);
  return { code, out, err };
}

const DRILL = { status: 'ok', fileName: 'physalis-manual-20261119T100000Z-ab12.phsbk', tasksOpened: 3, tasksTotal: 3, objectsOpened: 2, objectsTotal: 2 } as const;
const OK = {
  status: 'ok',
  keyId: '0a1b2c3d',
  pairsRekeyed: 3,
  pairsAlready: 2,
  objectsRekeyed: 4,
  objectsAlready: 0,
  ignored: 0,
  secret: 'resealed',
  drill: DRILL,
} as const;

describe('[ops:rotation-messages] phrases and outputs of rotate-key', () => {
  it('[ops:rotation-messages] ok: the phrase of the completed rotation, with the id, the numbers, the seal and the restore, and the reminder of the new key; exits with 0', async () => {
    const { code, out, err } = await run(OK);

    expect(code).toBe(0);
    expect(err).toBe('');
    expect(out).toBe(
      'Rotation complete: the new key (id 0a1b2c3d) opens all the backups and attachments in the destination. Pairs: 3 re-encrypted, 2 already up to date. Attachments: 4 re-encrypted, 0 already up to date. ' +
        'S3 secret: sealed with the new key. Restore drill with the new key: ok.\n' +
        'Store the new key in your password manager now, and discard the old one only after a successful restore drill.\n',
    );
  });

  it('[ops:rotation-messages] singular when the number is 1, ignored ones counted and each seal state', async () => {
    const single = await run({ ...OK, pairsRekeyed: 1, pairsAlready: 1, objectsRekeyed: 1, objectsAlready: 1, ignored: 1, secret: 'already' });
    expect(single.out).toContain('Pairs: 1 re-encrypted, 1 already up to date. Attachments: 1 re-encrypted, 1 already up to date. S3 secret: sealed with the new key.');
    expect(single.out).toContain('Ignored: 1 file in the destination that is neither a full backup nor an attachment copy (not touched).');

    const many = await run({ ...OK, ignored: 1234, secret: 'none' });
    expect(many.out).toContain('Ignored: 1,234 files in the destination that are neither a full backup nor an attachment copy (not touched).');
    expect(many.out).toContain('S3 secret: none stored.');

    const unreadable = await run({ ...OK, secret: 'unreadable' });
    expect(unreadable.code).toBe(0);
    expect(unreadable.out).toContain('the stored S3 secret does not open with either key: save the destination again when you return to S3');
  });

  it('[ops:rotation-messages] busy: nothing was done, exits with 3', async () => {
    expect(await run({ status: 'busy' })).toEqual({ code: 3, out: '', err: 'Another backup is in progress: nothing was done.\n' });
  });

  it('[ops:rotation-messages] one phrase per failure stage, exits with 1', async () => {
    const failed = (stage: 'preflight' | 'rekey' | 'commit' | 'verification', errorCode: 'wrong_key' | 'network_error' | 'internal' | 'backup_not_found') =>
      run({ status: 'failed', stage, errorCode, blocked: [] });

    expect(await failed('preflight', 'wrong_key')).toEqual({ code: 1, out: '', err: 'The rotation did not start (wrong_key): nothing was re-encrypted and the new key was not published.\n' });
    const rekey = await failed('rekey', 'network_error');
    expect(rekey.code).toBe(1);
    expect(rekey.err).toContain('The rotation stopped midway (network_error). Nothing was deleted and the new key was not published yet');
    expect(rekey.err).toContain('Repeat the command with the same two keys');
    expect((await failed('commit', 'internal')).err).toBe('The destination was re-encrypted, but the new key was not published (internal). Nothing was deleted; repeat the command with the same two keys.\n');
    const verification = (await failed('verification', 'backup_not_found')).err;
    expect(verification).toContain('the new key is already published: keep the old one');
    expect(verification).toContain('repeat the command with the same two keys: the pass finds everything ready, the seal stays as it is, and the restore drill runs again with the new key');
    expect(verification).not.toContain('run the restore drill again');
  });

  it('[ops:rotation-messages] stopped midway after finding blocked items: lists the names and does not say every file opens', async () => {
    const blocked = [{ name: 'physalis-manual-20261119T100000Z-ab12.phsbk', errorCode: 'tampered_file' as const }];

    const { code, err } = await run({ status: 'failed', stage: 'rekey', errorCode: 'network_error', blocked });

    expect(code).toBe(1);
    const lines = err.trimEnd().split('\n');
    expect(lines[0]).toBe('The rotation stopped midway (network_error). Nothing was deleted and the new key was not published yet. Up to the stop, 1 item in the destination did not open with either the old key or the new one:');
    expect(lines[1]).toBe('- physalis-manual-20261119T100000Z-ab12.phsbk (tampered_file)');
    expect(err).toContain('The others open with the old key or with the new one. Each item in the list is bad and the decision is yours');
    expect(err).not.toContain('each file opens with the old key or with the new one');
  });

  it('[ops:rotation-messages] blocked items: the names and the codes, cut at 20, and the decision of the person', async () => {
    const blocked = Array.from({ length: 23 }, (_, index) => ({ name: `physalis-object-${String(index).padStart(64, '0')}.phsobj`, errorCode: 'tampered_file' as const }));

    const { code, err } = await run({ status: 'failed', stage: 'rekey', errorCode: 'tampered_file', blocked });

    expect(code).toBe(1);
    const lines = err.trimEnd().split('\n');
    expect(lines[0]).toBe('The rotation stopped: 23 items in the destination do not open with either the old key or the new one. Nothing was deleted and the new key was not published yet.');
    expect(lines.filter((line) => line.startsWith('- '))).toEqual(blocked.slice(0, MAX_BLOCKED_LISTED).map((item) => `- ${item.name} (tampered_file)`));
    expect(lines).toContain('and 3 more.');
    expect(err).toContain('restore its copy from another place, or remove it by hand from the destination and run the command again');

    const one = await run({ status: 'failed', stage: 'rekey', errorCode: 'wrong_key', blocked: [{ name: 'physalis-manual-20261119T100000Z-ab12.phsbk', errorCode: 'wrong_key' }] });
    expect(one.err).toContain('The rotation stopped: 1 item in the destination does not open with either the old key or the new one.');
    expect(one.err).toContain('- physalis-manual-20261119T100000Z-ab12.phsbk (wrong_key)\n');
    expect(one.err).not.toContain('more.');
  });

  it('[ops:rotation-messages] a leftover argument is wrong usage (the main exits with 2); a pnpm `--` is ignored', () => {
    expect(rotateKeyUsageError([])).toBeNull();
    expect(rotateKeyUsageError(['--'])).toBeNull();
    expect(rotateKeyUsageError(['/path/of/the/key'])).toBe(USAGE);
    expect(rotateKeyUsageError(['--', 'extra'])).toBe(USAGE);
    expect(USAGE).toContain('BACKUP_NEW_MASTER_KEY_FILE');
  });
});
