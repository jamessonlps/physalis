import { AbsolutePathSchema, blankIsMissing, describeEnvIssues } from '@physalis/contracts/env';
import { z } from 'zod';
import { EnvError } from '../../platform/env.ts';
import type { BackupFolderBrowser } from '../../platform/deps.ts';
import { createBackupFolderBrowser, type BackupFolderBrowserConfig } from './folder-browser.ts';

const OptionalAbsolutePath = z.string().optional().transform(blankIsMissing).pipe(AbsolutePathSchema.max(4096).optional());

const BackupEnv = z.object({
  BACKUP_BROWSE_ROOT: OptionalAbsolutePath,
  BACKUP_BROWSE_ROOT_LABEL: z.string().optional().transform(blankIsMissing).pipe(z.string().max(4096).optional()),
});

export function readBackupEnv(source: Readonly<Record<string, string | undefined>>): BackupFolderBrowserConfig | undefined {
  const result = BackupEnv.safeParse(source);
  if (!result.success) throw new EnvError(describeEnvIssues(result.error.issues));
  const env = result.data;
  return env.BACKUP_BROWSE_ROOT === undefined ? undefined : { root: env.BACKUP_BROWSE_ROOT, rootLabel: env.BACKUP_BROWSE_ROOT_LABEL ?? env.BACKUP_BROWSE_ROOT };
}

export function backupDepsFromEnv(source: Readonly<Record<string, string | undefined>>): { readonly backupFolders?: BackupFolderBrowser } {
  const config = readBackupEnv(source);
  return config === undefined ? {} : { backupFolders: createBackupFolderBrowser(config) };
}
