import { describe, expect, it } from 'vitest';
import { runRestoreDrillNow, type RestoreDrillOutcome } from './command.ts';

async function run(outcome: RestoreDrillOutcome) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runRestoreDrillNow({ runRestoreDrill: () => Promise.resolve(outcome), print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

describe('restore-drill command', () => {
  it('[ops:restore-command] [ops:attachment-messages] [ops:english-output] succeeded: exits with 0 and says the file, the tasks and the attachments opened, with English numbers (comma in thousands)', async () => {
    expect(await run({ status: 'ok', fileName: 'physalis-daily-20261110T020000Z-ab12.phsbk', tasksOpened: 5000, tasksTotal: 12345, objectsOpened: 10, objectsTotal: 1500 })).toEqual({
      code: 0,
      out: 'Restore drill complete: physalis-daily-20261110T020000Z-ab12.phsbk. Tasks opened: 5,000 of 12,345. Attachments opened: 10 of 1,500.\n',
      err: '',
    });
  });

  it('[ops:restore-command] failed: exits with 1 and says the code', async () => {
    expect(await run({ status: 'failed', errorCode: 'count_mismatch' })).toEqual({ code: 1, out: '', err: 'The restore drill failed (count_mismatch). The temporary database was deleted.\n' });
  });

  it('[ops:restore-command] lock busy: exits with 3, like backup-now', async () => {
    expect(await run({ status: 'busy' })).toMatchObject({ code: 3, out: '' });
  });
});
