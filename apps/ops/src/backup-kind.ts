import type { BackupKind, BackupTrigger } from '@physalis/contracts';

const KIND_OF_TRIGGER: Record<BackupTrigger, BackupKind> = {
  scheduled: 'daily',
  pre_migration: 'pre_migration',
  manual: 'manual',
};

export function kindOfTrigger(trigger: BackupTrigger): BackupKind {
  return KIND_OF_TRIGGER[trigger];
}
