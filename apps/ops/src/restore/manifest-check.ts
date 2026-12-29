import { BackupError, type TransferredFile } from '@physalis/backup';
import type { BackupManifest } from '@physalis/contracts';

export function assertManifestDescribes(manifest: BackupManifest, fileName: string, read: TransferredFile): void {
  if (manifest.fileName !== fileName) throw new BackupError('invalid_manifest', 'the manifest belongs to another file');
  if (read.sha256 !== manifest.sha256) throw new BackupError('checksum_mismatch');
  if (read.sizeBytes !== manifest.sizeBytes) throw new BackupError('invalid_manifest', 'the size does not match');
}
