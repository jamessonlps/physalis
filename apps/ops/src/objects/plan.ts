import { ENCRYPTED_OVERHEAD_BYTES, objectCopyName, type DestinationObject } from '@physalis/backup';
import type { BackupSnapshotFile } from '@physalis/core';

export interface ObjectCopyPlan {
  readonly reuse: readonly BackupSnapshotFile[];
  readonly copy: readonly BackupSnapshotFile[];
}

export function planObjectCopies(files: readonly BackupSnapshotFile[], listed: readonly DestinationObject[]): ObjectCopyPlan {
  const sizes = new Map(listed.map((object) => [object.name, object.sizeBytes]));
  const reuse: BackupSnapshotFile[] = [];
  const copy: BackupSnapshotFile[] = [];
  for (const file of files) {
    const present = sizes.get(objectCopyName(file.key));
    (present === file.sizeBytes + ENCRYPTED_OVERHEAD_BYTES ? reuse : copy).push(file);
  }
  return { reuse, copy };
}
