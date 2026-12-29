import { S3DestinationConfig } from '@physalis/contracts';
import { AbsolutePathSchema, DatabaseUrlSchema, describeEnvIssues, envFailureMessage } from '@physalis/contracts/env';
import { readStorageEnv, type StorageConfig } from '@physalis/core';
import { telemetryEnvShape, telemetryOptionsFromEnv } from '@physalis/telemetry';
import { join } from 'node:path';
import { z } from 'zod';
import { ConfigError } from './errors.ts';

export interface DatabaseConfig {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly name: string;
}

export type PgToolsConfig =
  | { readonly kind: 'direct'; readonly binDir: string }
  | { readonly kind: 'docker'; readonly container: string };

export interface OpsBaseConfig {
  readonly database: DatabaseConfig;
  readonly masterKeyFile: string;
  readonly workDir: string;
  readonly tools: PgToolsConfig;
  readonly apiDir: string;
  readonly storage: StorageConfig | undefined;
  readonly telemetry: {
    readonly serviceName: string;
    readonly environment: string;
    readonly otlpEndpoint: string;
    readonly enabled: boolean;
  };
}

export interface OpsConfig extends OpsBaseConfig {
  readonly backupFolder: string;
}

export const DEFAULT_API_DIR = join(import.meta.dirname, '..', '..', 'api');

const DatabaseUrl = DatabaseUrlSchema.refine((value) => {
  if (!URL.canParse(value)) return true;
  const url = new URL(value);
  return url.username !== '' && url.password !== '' && url.pathname.length > 1;
});

const DatabaseEnv = z.object({ DATABASE_URL: DatabaseUrl });

const BaseEnv = DatabaseEnv.extend({
  BACKUP_MASTER_KEY_FILE: AbsolutePathSchema,
  OPS_WORK_DIR: AbsolutePathSchema,
  OPS_API_DIR: AbsolutePathSchema.default(DEFAULT_API_DIR),
  ...telemetryEnvShape('physalis-ops'),
});

const FolderEnv = z.object({ BACKUP_FOLDER: AbsolutePathSchema });

const ToolsEnv = z.discriminatedUnion('OPS_PG_TOOLS', [
  z.object({ OPS_PG_TOOLS: z.literal('direct'), OPS_PG_BIN_DIR: z.string().default('') }),
  z.object({ OPS_PG_TOOLS: z.literal('docker'), OPS_PG_CONTAINER: z.string().min(1) }),
]);

type Source = Readonly<Record<string, string | undefined>>;

function failWith(problems: readonly string[]): never {
  throw new ConfigError(envFailureMessage('Invalid configuration', problems));
}

function fail(issues: readonly z.core.$ZodIssue[]): never {
  return failWith(describeEnvIssues(issues));
}

function databaseOf(urlText: string): DatabaseConfig {
  const url = new URL(urlText);
  return {
    url: urlText,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port === '' ? 5432 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    name: decodeURIComponent(url.pathname.slice(1)),
  };
}

export function readDatabaseConfig(source: Source): DatabaseConfig {
  const result = DatabaseEnv.safeParse(source);
  if (!result.success) return fail(result.error.issues);
  return databaseOf(result.data.DATABASE_URL);
}

export function readOpsBaseConfig(source: Source): OpsBaseConfig {
  return parseBase(source, []);
}

function parseBase(source: Source, extraIssues: readonly z.core.$ZodIssue[]): OpsBaseConfig {
  const base = BaseEnv.safeParse(source);
  const tools = ToolsEnv.safeParse({ ...source, OPS_PG_TOOLS: source['OPS_PG_TOOLS'] ?? 'direct' });
  const storage = readStorageEnv(source);
  if (!base.success || !tools.success || extraIssues.length > 0 || storage.problems.length > 0) {
    return failWith([
      ...describeEnvIssues(base.success ? [] : base.error.issues),
      ...describeEnvIssues(extraIssues),
      ...describeEnvIssues(tools.success ? [] : tools.error.issues),
      ...storage.problems,
    ]);
  }
  const env = base.data;
  return {
    database: databaseOf(env.DATABASE_URL),
    masterKeyFile: env.BACKUP_MASTER_KEY_FILE,
    workDir: env.OPS_WORK_DIR,
    tools: tools.data.OPS_PG_TOOLS === 'docker' ? { kind: 'docker', container: tools.data.OPS_PG_CONTAINER } : { kind: 'direct', binDir: tools.data.OPS_PG_BIN_DIR },
    apiDir: env.OPS_API_DIR,
    storage: storage.config,
    telemetry: telemetryOptionsFromEnv(env),
  };
}

export function readOpsConfig(source: Source): OpsConfig {
  const folder = FolderEnv.safeParse(source);
  const base = parseBase(source, folder.success ? [] : folder.error.issues);
  return { ...base, backupFolder: FolderEnv.parse(source).BACKUP_FOLDER };
}

export type RecoverSource = { readonly kind: 'folder'; readonly folder: string } | { readonly kind: 's3'; readonly s3: S3DestinationConfig };

const RecoverS3Env = z.object({
  RECOVER_S3_ENDPOINT: S3DestinationConfig.shape.endpoint,
  RECOVER_S3_REGION: S3DestinationConfig.shape.region,
  RECOVER_S3_BUCKET: S3DestinationConfig.shape.bucket,
  RECOVER_S3_PREFIX: S3DestinationConfig.shape.prefix.default(''),
  RECOVER_S3_FORCE_PATH_STYLE: z.stringbool().default(false),
  RECOVER_S3_ACCESS_KEY_ID: S3DestinationConfig.shape.accessKeyId,
  RECOVER_S3_SECRET_ACCESS_KEY: S3DestinationConfig.shape.secretAccessKey,
});

export interface RecoverConfig {
  readonly base: OpsBaseConfig;
  readonly source: RecoverSource;
}

export function readRecoverConfig(source: Source, destination: 'folder' | 's3'): RecoverConfig {
  if (destination === 'folder') {
    const config = readOpsConfig(source);
    return { base: config, source: { kind: 'folder', folder: config.backupFolder } };
  }
  const s3 = RecoverS3Env.safeParse(source);
  const base = parseBase(source, s3.success ? [] : s3.error.issues);
  const env = RecoverS3Env.parse(source);
  return {
    base,
    source: {
      kind: 's3',
      s3: {
        endpoint: env.RECOVER_S3_ENDPOINT,
        region: env.RECOVER_S3_REGION,
        bucket: env.RECOVER_S3_BUCKET,
        prefix: env.RECOVER_S3_PREFIX,
        forcePathStyle: env.RECOVER_S3_FORCE_PATH_STYLE,
        accessKeyId: env.RECOVER_S3_ACCESS_KEY_ID,
        secretAccessKey: env.RECOVER_S3_SECRET_ACCESS_KEY,
      },
    },
  };
}

export interface RotateConfig extends OpsConfig {
  readonly newMasterKeyFile: string;
}

const RotateEnv = FolderEnv.extend({ BACKUP_NEW_MASTER_KEY_FILE: AbsolutePathSchema });

export function readRotateConfig(source: Source): RotateConfig {
  const rotate = RotateEnv.safeParse(source);
  const base = parseBase(source, rotate.success ? [] : rotate.error.issues);
  const env = RotateEnv.parse(source);
  return { ...base, backupFolder: env.BACKUP_FOLDER, newMasterKeyFile: env.BACKUP_NEW_MASTER_KEY_FILE };
}

export function assertDistinctKeys(oldKeyId: string, newKeyId: string): void {
  if (oldKeyId === newKeyId) {
    throw new ConfigError('The new key (BACKUP_NEW_MASTER_KEY_FILE) is the same master key as BACKUP_MASTER_KEY_FILE: generate another one with generate-key.');
  }
}
