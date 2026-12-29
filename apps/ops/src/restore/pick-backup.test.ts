import { describe, expect, it } from 'vitest';
import { latestCompleteBackup, requestedBackup } from './pick-backup.ts';

const file = (kind: string, stamp: string, suffix = 'ab12') => `physalis-${kind}-${stamp}-${suffix}.phsbk`;
const manifest = (name: string) => name.replace(/\.phsbk$/, '.json');
const complete = (name: string) => [name, manifest(name)];

describe('choice of the backup to restore', () => {
  it('[ops:restore-picks-backup] the most recent by the instant of the name, of any kind, with the manifest next to it', () => {
    const daily = file('daily', '20261110T020000Z');
    const manual = file('manual', '20261111T090000Z');
    const preMigration = file('pre_migration', '20261109T120000Z');

    expect(latestCompleteBackup([...complete(daily), ...complete(manual), ...complete(preMigration)])?.fileName).toBe(manual);
  });

  it('[ops:restore-picks-backup] without the manifest next to it, the file does not count (the backup did not finish)', () => {
    const older = file('daily', '20261110T020000Z');
    const newerWithoutManifest = file('daily', '20261111T020000Z');

    expect(latestCompleteBackup([...complete(older), newerWithoutManifest])?.fileName).toBe(older);
    expect(latestCompleteBackup([newerWithoutManifest])).toBeNull();
  });

  it('[ops:restore-picks-backup] names outside the pattern, loose manifests and an empty folder do not give a backup', () => {
    expect(latestCompleteBackup([])).toBeNull();
    expect(latestCompleteBackup(['read-me.txt', manifest(file('daily', '20261110T020000Z')), 'physalis-daily-20261399T020000Z-ab12.phsbk'])).toBeNull();
  });

  it('[ops:restore-picks-backup] in the same second, breaks the tie by the whole name, always the same', () => {
    const a = file('daily', '20261110T020000Z', 'aaaa');
    const b = file('daily', '20261110T020000Z', 'bbbb');

    expect(latestCompleteBackup([...complete(b), ...complete(a)])?.fileName).toBe(b);
    expect(latestCompleteBackup([...complete(a), ...complete(b)])?.fileName).toBe(b);
    expect(latestCompleteBackup([...complete(b), ...complete(file('daily', '20261109T020000Z'))])?.fileName).toBe(b);
  });

  it('[ops:recover-requested-file] the file requested by name only counts when complete and in the pattern', () => {
    const asked = file('manual', '20261101T080000Z');

    expect(requestedBackup([...complete(asked), ...complete(file('daily', '20261111T020000Z'))], asked)?.fileName).toBe(asked);
    expect(requestedBackup([asked], asked)).toBeNull();
    expect(requestedBackup([manifest(asked)], asked)).toBeNull();
    expect(requestedBackup(['../secret'], '../secret')).toBeNull();
  });
});
