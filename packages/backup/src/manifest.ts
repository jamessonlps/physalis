import { BackupManifest } from '@physalis/contracts';
import { BackupError } from './errors.ts';

export function parseBackupManifest(value: unknown): BackupManifest {
  const parsed = BackupManifest.safeParse(value);
  if (!parsed.success) throw new BackupError('invalid_manifest');
  return parsed.data;
}

export function parseBackupManifestJson(text: string): BackupManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BackupError('invalid_manifest');
  }
  return parseBackupManifest(value);
}

export function serializeBackupManifest(manifest: BackupManifest): string {
  return `${JSON.stringify(parseBackupManifest(manifest), null, 2)}\n`;
}
