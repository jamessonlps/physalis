import { ENCRYPTED_OVERHEAD_BYTES, objectCopyName } from '@physalis/backup';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { planObjectCopies } from './plan.ts';

function file(sizeBytes: number) {
  return { key: `${randomUUID()}/${randomUUID()}`, sizeBytes, sha256: 'a'.repeat(64) };
}

describe('attachment copy plan', () => {
  it('[ops:objects-incremental-plan] reuses what is in the destination with the right encrypted size and copies the missing or truncated one', () => {
    const present = file(5000);
    const absent = file(10);
    const truncated = file(70_000);
    const tooBig = file(300);
    const listed = [
      { name: objectCopyName(present.key), sizeBytes: 5000 + ENCRYPTED_OVERHEAD_BYTES },
      { name: objectCopyName(truncated.key), sizeBytes: 70_000 + ENCRYPTED_OVERHEAD_BYTES - 1 },
      { name: objectCopyName(tooBig.key), sizeBytes: 300 + ENCRYPTED_OVERHEAD_BYTES + 1 },
      { name: objectCopyName(absent.key).replace('.phsobj', '.phsobj.partial'), sizeBytes: 10 + ENCRYPTED_OVERHEAD_BYTES },
      { name: 'physalis-daily-20261110T030000Z-a1b2.phsbk', sizeBytes: 5000 + ENCRYPTED_OVERHEAD_BYTES },
    ];

    const plan = planObjectCopies([present, absent, truncated, tooBig], listed);

    expect(plan.reuse).toEqual([present]);
    expect(plan.copy).toEqual([absent, truncated, tooBig]);
  });

  it('[ops:objects-incremental-plan] without attachments there is nothing to reuse or copy, and an empty destination copies everything', () => {
    expect(planObjectCopies([], [])).toEqual({ reuse: [], copy: [] });
    const files = [file(1), file(2)];
    expect(planObjectCopies(files, [])).toEqual({ reuse: [], copy: files });
  });
});
