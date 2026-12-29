import {
  BackupError,
  deriveSubkeys,
  openSealedSecret,
  readMasterKey,
  S3Destination,
  type BackupDestination,
  type MasterKey,
} from '@physalis/backup';
import { BACKUP_S3_SECRET_AAD } from '@physalis/contracts';
import { createObjectStorage, openBackupOps, type BackupDestinationForOps, type BackupOps, type ObjectStorage } from '@physalis/core';
import { SubfolderDestination } from '../backup-folder.ts';
import { assertDistinctKeys, type OpsBaseConfig, type OpsConfig, type RotateConfig } from '../config.ts';
import type { Clock, OpsLog } from '../log.ts';
import { createPgTools, type PgTools } from './pg-tools.ts';

export interface OpsBaseContext {
  readonly ops: BackupOps;
  readonly masterKey: MasterKey;
  readonly tools: PgTools;
  toolsFor(database: string): PgTools;
  readonly databaseUrl: string;
  readonly workDir: string;
  readonly apiDir: string;
  readonly clock: Clock;
  readonly log: OpsLog;
  readonly storage: ObjectStorage | undefined;
  readonly migrationsFolder: string | undefined;
}

export interface OpsContext extends OpsBaseContext {
  openDestination(settings: BackupDestinationForOps): BackupDestination;
}

export function openSecretWithAny(masterKeys: readonly MasterKey[], sealed: string): string {
  let failure: unknown = new BackupError('wrong_key');
  for (const masterKey of masterKeys) {
    try {
      return openSealedSecret(masterKey, sealed, BACKUP_S3_SECRET_AAD);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

function destinationOpenerFor(masterKeys: readonly MasterKey[], folder: string): (settings: BackupDestinationForOps) => BackupDestination {
  return (settings) =>
    settings.kind === 'folder'
      ? new SubfolderDestination(folder, settings.path)
      : new S3Destination({
          endpoint: settings.endpoint,
          region: settings.region,
          bucket: settings.bucket,
          prefix: settings.prefix,
          forcePathStyle: settings.forcePathStyle,
          accessKeyId: settings.accessKeyId,
          secretAccessKey: openSecretWithAny(masterKeys, settings.secretSealed),
        });
}

export function destinationOpener(masterKey: MasterKey, folder: string): (settings: BackupDestinationForOps) => BackupDestination {
  return destinationOpenerFor([masterKey], folder);
}

export function rotationDestinationOpener(oldKey: MasterKey, newKey: MasterKey, folder: string): (settings: BackupDestinationForOps) => BackupDestination {
  return destinationOpenerFor([oldKey, newKey], folder);
}

export interface OpsContextOverrides {
  readonly clock?: Clock;
  readonly tools?: PgTools;
  readonly openDestination?: (settings: BackupDestinationForOps) => BackupDestination;
  readonly migrationsFolder?: string;
  readonly apiDir?: string;
  readonly storage?: ObjectStorage;
}

export interface OpenedContext<Context> {
  readonly context: Context;
  close(): Promise<void>;
}

export type OpenedOpsContext = OpenedContext<OpsContext>;

export async function openBaseContext(config: OpsBaseConfig, log: OpsLog, overrides: OpsContextOverrides = {}): Promise<OpenedContext<OpsBaseContext>> {
  const masterKey = await readMasterKey(config.masterKeyFile);
  const opened = openBackupOps(config.database.url, {
    onPoolError: () => {
      log.error({}, 'error on an idle database connection');
    },
  });
  const { database } = config;
  const toolsFor = (name: string): PgTools => createPgTools(config.tools, { host: database.host, port: database.port, user: database.user, password: database.password, database: name });
  return {
    context: {
      ops: opened.ops,
      masterKey,
      tools: overrides.tools ?? toolsFor(database.name),
      toolsFor,
      databaseUrl: database.url,
      workDir: config.workDir,
      apiDir: overrides.apiDir ?? config.apiDir,
      clock: overrides.clock ?? { now: () => new Date() },
      log,
      storage: overrides.storage ?? (config.storage === undefined ? undefined : createObjectStorage({ ...config.storage, log })),
      migrationsFolder: overrides.migrationsFolder,
    },
    close: () => opened.close(),
  };
}

export async function openOpsContext(config: OpsConfig, log: OpsLog, overrides: OpsContextOverrides = {}): Promise<OpenedOpsContext> {
  const opened = await openBaseContext(config, log, overrides);
  return {
    context: { ...opened.context, openDestination: overrides.openDestination ?? destinationOpener(opened.context.masterKey, config.backupFolder) },
    close: () => opened.close(),
  };
}

export interface OpenedRotationContext extends OpenedOpsContext {
  readonly newMasterKey: MasterKey;
}

export async function openRotationContext(config: RotateConfig, log: OpsLog, overrides: OpsContextOverrides = {}): Promise<OpenedRotationContext> {
  const opened = await openBaseContext(config, log, overrides);
  try {
    const { masterKey } = opened.context;
    const newMasterKey = await readMasterKey(config.newMasterKeyFile);
    assertDistinctKeys(keyIdOf(masterKey), keyIdOf(newMasterKey));
    return {
      context: { ...opened.context, openDestination: overrides.openDestination ?? rotationDestinationOpener(masterKey, newMasterKey, config.backupFolder) },
      newMasterKey,
      close: () => opened.close(),
    };
  } catch (error) {
    await opened.close();
    throw error;
  }
}

export function keyIdOf(masterKey: MasterKey): string {
  return deriveSubkeys(masterKey).keyId;
}
