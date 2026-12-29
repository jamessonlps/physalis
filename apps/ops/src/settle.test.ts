import { BackupError } from '@physalis/backup';
import { describe, expect, it } from 'vitest';
import { kindOfTrigger } from './backup-kind.ts';
import type { BackupArtifacts } from './outcome.ts';
import { finishInputOf, outcomeOf, settle } from './settle.ts';

const ARTIFACTS: BackupArtifacts = { fileName: 'physalis-daily-20261111T120000Z-ab12.phsbk', sizeBytes: 10, sha256: 'a'.repeat(64), details: { tables: 3 } };

describe('outcome of a backup', () => {
  it('the value passes; the failure becomes only the stable code, never the message', async () => {
    expect(await settle(() => Promise.resolve(7))).toEqual({ ok: true, value: 7 });
    expect(await settle(() => Promise.reject(new BackupError('folder_unavailable', 'detail')))).toEqual({ ok: false, errorCode: 'folder_unavailable' });
    expect(await settle(() => Promise.reject(new Error('password in the message')))).toEqual({ ok: false, errorCode: 'internal' });
  });

  it('the end of the run carries the file and the numbers, or only the error code', () => {
    expect(finishInputOf({ ok: true, value: ARTIFACTS })).toEqual({ ok: true, fileName: ARTIFACTS.fileName, sizeBytes: 10, sha256: ARTIFACTS.sha256, details: { tables: 3 } });
    expect(finishInputOf({ ok: false, errorCode: 'pg_dump_failed' })).toEqual({ ok: false, errorCode: 'pg_dump_failed' });
  });

  it('whoever asked for the backup sees ok with the file, or failed with the code', () => {
    expect(outcomeOf({ ok: true, value: ARTIFACTS })).toEqual({ status: 'ok', ...ARTIFACTS });
    expect(outcomeOf({ ok: false, errorCode: 'internal' })).toEqual({ status: 'failed', errorCode: 'internal' });
  });

  it('the file kind follows the trigger: scheduled is daily, the others carry the trigger name', () => {
    expect(kindOfTrigger('scheduled')).toBe('daily');
    expect(kindOfTrigger('pre_migration')).toBe('pre_migration');
    expect(kindOfTrigger('manual')).toBe('manual');
  });
});
