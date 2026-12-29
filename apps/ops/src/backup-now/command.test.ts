import { describe, expect, it } from 'vitest';
import type { BackupRunOutcome } from '../outcome.ts';
import { EXIT_BUSY, runBackupNow } from './command.ts';

async function run(outcome: BackupRunOutcome) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runBackupNow({ runBackup: () => Promise.resolve(outcome), print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out, err };
}

describe('backup-now command', () => {
  it('[ops:busy-exits-with-3] with another backup in progress, says "busy", exits with 3 and prints nothing as done', async () => {
    const { code, out, err } = await run({ status: 'busy' });

    expect(EXIT_BUSY).toBe(3);
    expect(code).toBe(3);
    expect(err).toEqual(['Busy: another backup is in progress. No backup was made.\n']);
    expect(out).toEqual([]);
  });

  it('[ops:busy-exits-with-3] the finished backup exits with 0, with the file name and the size in Portuguese', async () => {
    const { code, out, err } = await run({ status: 'ok', fileName: 'physalis-manual-20261111T120000Z-ab12.phsbk', sizeBytes: 2_621_440, sha256: 'a'.repeat(64), details: {} });

    expect(code).toBe(0);
    expect(out).toEqual(['Backup complete: physalis-manual-20261111T120000Z-ab12.phsbk (2.5 MB).\n']);
    expect(err).toEqual([]);
  });

  it('[ops:attachment-messages] the completed backup says how many attachments it copied and how many were already in the destination', async () => {
    const { code, out } = await run({
      status: 'ok',
      fileName: 'physalis-manual-20261111T120000Z-ab12.phsbk',
      sizeBytes: 2_621_440,
      sha256: 'a'.repeat(64),
      details: { objects_total: 5, objects_copied: 2, objects_reused: 2, objects_missing: 1 },
    });

    expect(code).toBe(0);
    expect(out).toEqual(['Backup complete: physalis-manual-20261111T120000Z-ab12.phsbk (2.5 MB).\nAttachments: 2 copies made, 2 were already in the destination. 1 without an object at the origin.\n']);
  });

  it('[ops:busy-exits-with-3] the failure exits with 1 and says only the code, without confusing it with the busy one', async () => {
    const { code, out, err } = await run({ status: 'failed', errorCode: 'pg_dump_failed' });

    expect(code).toBe(1);
    expect(err).toEqual(['The backup failed (pg_dump_failed).\n']);
    expect(out).toEqual([]);
  });
});
