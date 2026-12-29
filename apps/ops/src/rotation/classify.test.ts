import { BackupError, backupFileName, manifestNameOf, objectCopyName } from '@physalis/backup';
import { describe, expect, it } from 'vitest';
import { assertSamePlaintext, classifyObjectCopy, drillFailureCode, classifyPair, isItemProblem, planRotation, type HeaderRead, type ManifestRead } from './classify.ts';

const KEYS = { oldKeyId: 'aaaaaaaa', newKeyId: 'bbbbbbbb' };
const OTHER = 'cccccccc';
const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);
const header = (keyId: string): HeaderRead => ({ ok: true, keyId });
const manifest = (keyId: string, sha256: string = SHA): ManifestRead => ({ ok: true, keyId, sha256 });
const pair = (fileKey: string, manifestKey: string, sameSha: boolean) =>
  classifyPair({ header: header(fileKey), manifest: manifest(manifestKey), fileSha256: sameSha ? SHA : OTHER_SHA }, KEYS);

describe('[ops:rotation-item-classification] targets and order of the pass', () => {
  it('[ops:rotation-item-classification] copies first, then the pairs from the newest to the oldest; incomplete and foreign ones only counted', () => {
    const daily = backupFileName('daily', new Date('2026-11-10T02:00:00Z'), '0001');
    const manual = backupFileName('manual', new Date('2026-11-12T08:30:00Z'), '0002');
    const sameSecondA = backupFileName('pre_migration', new Date('2026-11-11T09:00:00Z'), '00aa');
    const sameSecondB = backupFileName('manual', new Date('2026-11-11T09:00:00Z'), '00bb');
    const orphanFile = backupFileName('daily', new Date('2026-11-09T02:00:00Z'), '0003');
    const orphanManifest = manifestNameOf(backupFileName('daily', new Date('2026-11-08T02:00:00Z'), '0004'));
    const copyA = objectCopyName('a');
    const copyB = objectCopyName('b');
    const names = [daily, manifestNameOf(daily), copyB, sameSecondA, manifestNameOf(sameSecondA), orphanFile, orphanManifest, 'notes.txt', manual, manifestNameOf(manual), copyA, sameSecondB, manifestNameOf(sameSecondB)];

    const plan = planRotation(names);

    const pairOf = (fileName: string) => ({ kind: 'pair', fileName, manifestName: manifestNameOf(fileName) });
    expect(plan.targets).toEqual([
      ...[copyA, copyB].sort().map((name) => ({ kind: 'object', name })),
      pairOf(manual),
      pairOf(sameSecondA),
      pairOf(sameSecondB),
      pairOf(daily),
    ]);
    expect(plan.ignored).toBe(3);
    expect(planRotation([])).toEqual({ targets: [], ignored: 0 });
    expect(planRotation([...names].reverse()).targets).toEqual(plan.targets);
  });
});

describe('[ops:rotation-item-classification] attachment copy', () => {
  it('[ops:rotation-item-classification] new id is done, old is rekey, another is wrong_key and a bad header carries its own code', () => {
    expect(classifyObjectCopy(header(KEYS.newKeyId), KEYS)).toEqual({ action: 'done' });
    expect(classifyObjectCopy(header(KEYS.oldKeyId), KEYS)).toEqual({ action: 'rekey' });
    expect(classifyObjectCopy(header(OTHER), KEYS)).toEqual({ action: 'blocked', errorCode: 'wrong_key' });
    expect(classifyObjectCopy({ ok: false, errorCode: 'unknown_format' }, KEYS)).toEqual({ action: 'blocked', errorCode: 'unknown_format' });
  });
});

describe('[ops:rotation-item-classification] pair', () => {
  it('[ops:rotation-item-classification] the whole table: rekey, done, finish_manifest and each block with the right code', () => {
    const { oldKeyId: o, newKeyId: n } = KEYS;
    expect(pair(o, o, true)).toEqual({ action: 'rekey' });
    expect(pair(n, n, true)).toEqual({ action: 'done' });
    expect(pair(n, o, false)).toEqual({ action: 'finish_manifest' });
    expect(pair(o, o, false)).toEqual({ action: 'blocked', errorCode: 'checksum_mismatch' });
    expect(pair(n, n, false)).toEqual({ action: 'blocked', errorCode: 'checksum_mismatch' });
    expect(pair(o, n, true)).toEqual({ action: 'blocked', errorCode: 'invalid_manifest' });
    expect(pair(o, n, false)).toEqual({ action: 'blocked', errorCode: 'invalid_manifest' });
    expect(pair(n, o, true)).toEqual({ action: 'blocked', errorCode: 'invalid_manifest' });
    expect(pair(OTHER, OTHER, true)).toEqual({ action: 'blocked', errorCode: 'wrong_key' });
    expect(pair(OTHER, o, false)).toEqual({ action: 'blocked', errorCode: 'wrong_key' });
    expect(pair(o, OTHER, false)).toEqual({ action: 'blocked', errorCode: 'wrong_key' });
    expect(classifyPair({ header: { ok: false, errorCode: 'unsupported_version' }, manifest: manifest(o), fileSha256: SHA }, KEYS)).toEqual({ action: 'blocked', errorCode: 'unsupported_version' });
    expect(classifyPair({ header: header(o), manifest: { ok: false }, fileSha256: SHA }, KEYS)).toEqual({ action: 'blocked', errorCode: 'invalid_manifest' });
  });

  it('[ops:rotation-item-classification] an item error blocks only it; a failure of the destination or any other stops the pass', () => {
    for (const code of ['wrong_key', 'tampered_file', 'checksum_mismatch', 'unknown_format', 'unsupported_version', 'invalid_manifest'] as const) expect(isItemProblem(new BackupError(code))).toBe(true);
    for (const code of ['network_error', 'folder_unavailable', 'backup_not_found', 'internal'] as const) expect(isItemProblem(new BackupError(code))).toBe(false);
    expect(isItemProblem(new Error('other'))).toBe(false);
  });

  it('[ops:rotation-item-classification] the plaintext checked after the re-encryption: same sha256 and size, otherwise checksum_mismatch', () => {
    const digest = { sizeBytes: 10, sha256: SHA };
    expect(() => {
      assertSamePlaintext(digest, { ...digest });
    }).not.toThrow();
    expect(() => {
      assertSamePlaintext(digest, { ...digest, sha256: OTHER_SHA });
    }).toThrow(expect.objectContaining({ code: 'checksum_mismatch' }));
    expect(() => {
      assertSamePlaintext(digest, { ...digest, sizeBytes: 11 });
    }).toThrow(expect.objectContaining({ code: 'checksum_mismatch' }));
  });
});

describe('[ops:rotation-item-classification] final tested restore', () => {
  it('[ops:rotation-item-classification] the check failure carries the error code, or busy if the lock was taken before it', () => {
    expect(drillFailureCode({ status: 'failed', errorCode: 'backup_not_found' })).toBe('backup_not_found');
    expect(drillFailureCode({ status: 'busy' })).toBe('busy');
  });
});
