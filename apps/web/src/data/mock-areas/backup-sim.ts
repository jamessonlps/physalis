import type { BackupDestination, BackupDestinationInput, BackupOverview, BackupReason, FolderListing } from '@physalis/ui';

export const SIMULATED_BACKUP_ROOT_LABEL = '/Users/you/Physalis/backups';

export const SIMULATED_FOLDERS: readonly string[] = [
  'Google Drive',
  'Google Drive/Physalis',
  'Google Drive/Physalis/2026',
  'Google Drive/Physalis/Old',
  'Google Drive/Photos',
  'OneDrive',
  'OneDrive/Backups',
  'Personal',
];

const COLLATOR = new Intl.Collator('en');

export function simulatedFolderTree(created: readonly string[]): readonly string[] {
  const tree = new Set(SIMULATED_FOLDERS);
  for (const path of created) {
    const parts = path.split('/');
    for (let depth = 1; depth <= parts.length; depth += 1) tree.add(parts.slice(0, depth).join('/'));
  }
  return [...tree];
}

export function listSimulatedFolder(path: string, created: readonly string[] = []): FolderListing | null {
  const tree = simulatedFolderTree(created);
  if (path !== '' && !tree.includes(path)) return null;
  const prefix = path === '' ? '' : `${path}/`;
  const entries = tree.filter((folder) => folder.startsWith(prefix) && !folder.slice(prefix.length).includes('/')).map((folder) => ({
    name: folder.slice(prefix.length),
    path: folder,
  }));
  entries.sort((a, b) => COLLATOR.compare(a.name, b.name));
  const cut = path.lastIndexOf('/');
  return { path, parent: path === '' ? null : path.slice(0, Math.max(cut, 0)), entries, truncated: false };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const SIMULATED_VALIDATION_MS = 2_500;

function iso(now: Date, agoMs: number): string {
  return new Date(now.getTime() - agoMs).toISOString();
}

export function evaluateBackup(
  overview: Pick<BackupOverview, 'lastBackup' | 'lastRestoreDrill' | 'validation' | 'serviceActive'>,
  now: Date,
): BackupOverview['evaluation'] {
  const reasons: BackupReason[] = [];
  const { lastBackup, lastRestoreDrill } = overview;
  const finishedAt = (run: NonNullable<typeof lastBackup>) => Date.parse(run.finishedAt ?? run.startedAt);
  if (lastBackup === null) reasons.push('no_backup_yet');
  else if (lastBackup.status === 'failed') reasons.push('last_backup_failed');
  else if (now.getTime() - finishedAt(lastBackup) > 36 * HOUR_MS) reasons.push('backup_overdue');
  if (lastRestoreDrill === null) reasons.push('no_restore_drill_yet');
  else if (lastRestoreDrill.status === 'failed') reasons.push('last_restore_drill_failed');
  else if (now.getTime() - finishedAt(lastRestoreDrill) > 35 * DAY_MS) reasons.push('restore_drill_overdue');
  if (!overview.serviceActive) reasons.push('service_stopped');
  if (overview.validation.status !== 'ok') reasons.push('destination_not_validated');
  const failed = reasons.includes('last_backup_failed') || reasons.includes('last_restore_drill_failed');
  return { level: failed ? 'error' : reasons.length > 0 ? 'warning' : 'ok', reasons };
}

function withEvaluation(overview: Omit<BackupOverview, 'evaluation'>, now: Date): BackupOverview {
  return { ...overview, evaluation: evaluateBackup(overview, now) };
}

export function initialBackup(now: Date): BackupOverview {
  return withEvaluation(
    {
      lastBackup: {
        status: 'ok',
        startedAt: iso(now, 5 * HOUR_MS),
        finishedAt: iso(now, 5 * HOUR_MS - 3 * 60_000),
        sizeBytes: 48_300_000,
        destinationKind: 'folder',
        errorCode: null,
      },
      lastRestoreDrill: {
        status: 'ok',
        startedAt: iso(now, 6 * DAY_MS),
        finishedAt: iso(now, 6 * DAY_MS - 8 * 60_000),
        sizeBytes: 47_900_000,
        destinationKind: 'folder',
        errorCode: null,
      },
      destination: { kind: 'folder', path: '', rootLabel: SIMULATED_BACKUP_ROOT_LABEL },
      validation: { status: 'ok', requestedAt: iso(now, 6 * DAY_MS), validatedAt: iso(now, 6 * DAY_MS - 60_000), errorCode: null },
      serviceActive: true,
    },
    now,
  );
}

export type SimulatedSave =
  | { ok: true; overview: BackupOverview }
  | { ok: false; field: 'secretAccessKey'; code: 'required' };

function sameFields(destination: BackupDestination, input: Extract<BackupDestinationInput, { kind: 's3' }>): boolean {
  return (
    destination.kind === 's3' &&
    destination.endpoint === input.endpoint &&
    destination.region === input.region &&
    destination.bucket === input.bucket &&
    destination.prefix === input.prefix &&
    destination.forcePathStyle === input.forcePathStyle &&
    destination.accessKeyId === input.accessKeyId
  );
}

export function saveSimulatedDestination(overview: BackupOverview, input: BackupDestinationInput, now: Date): SimulatedSave {
  const validation: BackupOverview['validation'] = { status: 'pending', requestedAt: now.toISOString(), validatedAt: null, errorCode: null };
  if (input.kind === 'folder') {
    return { ok: true, overview: withEvaluation({ ...overview, destination: { kind: 'folder', path: input.path, rootLabel: SIMULATED_BACKUP_ROOT_LABEL }, validation }, now) };
  }
  const { secretAccessKey, ...fields } = input;
  const keeps = secretAccessKey === null && overview.destination.kind === 's3' && overview.destination.hasSecret && sameFields(overview.destination, input);
  if (secretAccessKey === null && !keeps) return { ok: false, field: 'secretAccessKey', code: 'required' };
  return { ok: true, overview: withEvaluation({ ...overview, destination: { ...fields, hasSecret: true }, validation }, now) };
}

export function requestSimulatedValidation(overview: BackupOverview, now: Date): BackupOverview {
  return withEvaluation({ ...overview, validation: { status: 'pending', requestedAt: now.toISOString(), validatedAt: null, errorCode: null } }, now);
}

export function simulatedValidationOutcome(destination: BackupDestination): { errorCode: string | null } {
  if (destination.kind === 'folder') return { errorCode: null };
  if (destination.bucket.includes('nonexistent')) return { errorCode: 'bucket_not_found' };
  if (destination.accessKeyId.includes('invalid')) return { errorCode: 'invalid_credentials' };
  return { errorCode: null };
}

export function finishSimulatedValidation(overview: BackupOverview, now: Date): BackupOverview {
  const { errorCode } = simulatedValidationOutcome(overview.destination);
  const validation: BackupOverview['validation'] =
    errorCode === null
      ? { status: 'ok', requestedAt: overview.validation.requestedAt, validatedAt: now.toISOString(), errorCode: null }
      : { status: 'failed', requestedAt: overview.validation.requestedAt, validatedAt: null, errorCode };
  return withEvaluation({ ...overview, validation }, now);
}
