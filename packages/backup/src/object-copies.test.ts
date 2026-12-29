import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  assertObjectName,
  backupFileName,
  DEFAULT_RETENTION,
  isObjectCopyName,
  manifestNameOf,
  OBJECT_COPY_NAME_PATTERN,
  objectCopyName,
  selectBackupsToDelete,
  selectUnreferencedObjectCopies,
} from './index.ts';

function key(): string {
  return `${randomUUID()}/${randomUUID()}`;
}

describe('object copy', () => {
  it('[backup:object-copy-name] the name is deterministic, reveals neither the workspace nor the file, matches the pattern and is ignored by retention', () => {
    const objectKey = key();
    const name = objectCopyName(objectKey);
    expect(name).toBe(`physalis-object-${createHash('sha256').update(objectKey).digest('hex')}.phsobj`);
    expect(objectCopyName(objectKey)).toBe(name);
    expect(objectCopyName(key())).not.toBe(name);
    for (const part of objectKey.split('/')) {
      expect(name).not.toContain(part);
    }
    expect(OBJECT_COPY_NAME_PATTERN.test(name)).toBe(true);
    expect(isObjectCopyName(name)).toBe(true);
    expect(() => {
      assertObjectName(name);
    }).not.toThrow();

    const copies = Array.from({ length: 50 }, () => objectCopyName(key()));
    const oldest = backupFileName('daily', new Date('2026-01-01T00:00:00Z'), '0001');
    const newest = backupFileName('daily', new Date('2026-01-02T00:00:00Z'), '0002');
    const doomed = selectBackupsToDelete([...copies, oldest, newest], { ...DEFAULT_RETENTION, daily: 1 });
    expect(doomed).toEqual([oldest, manifestNameOf(oldest)]);
  });

  it('the pattern refuses a name outside the format', () => {
    const name = objectCopyName(key());
    for (const other of [
      name.toUpperCase(),
      name.replace('.phsobj', '.phsbk'),
      `${name}.partial`,
      `folder/${name}`,
      name.replace('object', 'file'),
      `physalis-object-${'a'.repeat(63)}.phsobj`,
      `physalis-object-${'a'.repeat(65)}.phsobj`,
      `${name}\n`,
      '',
    ]) {
      expect(isObjectCopyName(other), other).toBe(false);
    }
  });

  it('[backup:copies-no-reference] only the copy name without a referenced key comes out; backup, manifest and foreign names never come out', () => {
    const kept = key();
    const orphan = key();
    const alsoOrphan = key();
    const backup = backupFileName('manual', new Date('2026-11-10T03:00:00Z'), 'abcd');
    const listed = [
      objectCopyName(kept),
      objectCopyName(orphan),
      objectCopyName(alsoOrphan),
      objectCopyName(orphan),
      backup,
      manifestNameOf(backup),
      'notes.txt',
      `${objectCopyName(orphan)}.partial`,
      objectCopyName(orphan).toUpperCase(),
    ];
    const doomed = selectUnreferencedObjectCopies(listed, [kept, key()]);
    expect([...doomed].sort()).toEqual([objectCopyName(orphan), objectCopyName(alsoOrphan)].sort());

    expect(selectUnreferencedObjectCopies(listed, [kept, orphan, alsoOrphan])).toEqual([]);
    expect(selectUnreferencedObjectCopies([], [kept])).toEqual([]);
    expect(selectUnreferencedObjectCopies([backup, manifestNameOf(backup), objectCopyName(kept)], [])).toEqual([objectCopyName(kept)]);
  });
});
