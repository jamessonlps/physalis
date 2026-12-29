import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { DEFAULT_API_DIR, readDatabaseConfig, readOpsBaseConfig, readOpsConfig, readRecoverConfig } from './config.ts';
import { ConfigError } from './errors.ts';

const SECRET = 'password-that-never-leaves-in-a-message';
const BASE = {
  DATABASE_URL: `postgres://physalis:${SECRET}@db.internal:5433/physalis`,
  BACKUP_MASTER_KEY_FILE: '/run/secrets/master-key',
  BACKUP_FOLDER: '/mnt/c/Backups/physalis',
  OPS_WORK_DIR: '/var/lib/physalis-ops',
};

function failure(source: Record<string, string | undefined>): string {
  try {
    readOpsConfig(source);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('should have refused the configuration');
}

describe('ops configuration', () => {
  it('[ops:config] reads the database URL in parts and uses the direct tools and telemetry turned off by default', () => {
    const config = readOpsConfig(BASE);

    expect(config).toEqual({
      database: { url: BASE.DATABASE_URL, host: 'db.internal', port: 5433, user: 'physalis', password: SECRET, name: 'physalis' },
      masterKeyFile: '/run/secrets/master-key',
      backupFolder: '/mnt/c/Backups/physalis',
      workDir: '/var/lib/physalis-ops',
      tools: { kind: 'direct', binDir: '' },
      apiDir: DEFAULT_API_DIR,
      telemetry: { serviceName: 'physalis-ops', environment: 'dev', otlpEndpoint: 'http://127.0.0.1:4318', enabled: false },
    });
  });

  it('[ops:config] the port has a default, the user and the password come decoded, and the IPv6 loses the brackets', () => {
    const config = readOpsConfig({ ...BASE, DATABASE_URL: 'postgresql://user:p%40ss%2Fword@[::1]/my%20database' });

    expect(config.database).toMatchObject({ host: '::1', port: 5432, user: 'user', password: 'p@ss/word', name: 'my database' });
  });

  it('[ops:config] the tools mode: direct with the executables folder, or through docker with the container', () => {
    expect(readOpsConfig({ ...BASE, OPS_PG_TOOLS: 'direct', OPS_PG_BIN_DIR: '/usr/lib/postgresql/18/bin' }).tools).toEqual({ kind: 'direct', binDir: '/usr/lib/postgresql/18/bin' });
    expect(readOpsConfig({ ...BASE, OPS_PG_TOOLS: 'docker', OPS_PG_CONTAINER: 'physalis-postgres-1' }).tools).toEqual({ kind: 'docker', container: 'physalis-postgres-1' });
  });

  it('[ops:config] telemetry comes from the environment, with the names of .env.example', () => {
    const config = readOpsConfig({ ...BASE, TELEMETRY_ENABLED: 'true', OTEL_SERVICE_NAME: 'ops-production', OTEL_DEPLOYMENT_ENVIRONMENT: 'production', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://lgtm:4318' });

    expect(config.telemetry).toEqual({ serviceName: 'ops-production', environment: 'production', otlpEndpoint: 'http://lgtm:4318', enabled: true });
  });

  it('[ops:config] invalid telemetry from the environment is refused by name and code, without the value', () => {
    const message = failure({ ...BASE, TELEMETRY_ENABLED: 'maybe', OTEL_EXPORTER_OTLP_ENDPOINT: `ftp://${SECRET}`, OTEL_SERVICE_NAME: '' });

    expect(message).toBe('Invalid configuration: TELEMETRY_ENABLED (invalid_value), OTEL_EXPORTER_OTLP_ENDPOINT (invalid_format), OTEL_SERVICE_NAME (too_small).');
    expect(message).not.toContain(SECRET);
  });

  it('[ops:config] the error only says the name and the code of each variable, in order, and never the value', () => {
    const message = failure({ DATABASE_URL: `postgres://physalis:${SECRET}@db/`, BACKUP_FOLDER: 'folder/relative', OPS_PG_TOOLS: 'docker' });

    expect(message).toBe('Invalid configuration: DATABASE_URL (custom), BACKUP_MASTER_KEY_FILE (invalid_type), OPS_WORK_DIR (invalid_type), BACKUP_FOLDER (custom), OPS_PG_CONTAINER (invalid_type).');
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain('folder/relative');
  });

  it('[ops:config] docker mode without the container is refused even with the rest right, only by name and code', () => {
    expect(failure({ ...BASE, OPS_PG_TOOLS: 'docker' })).toBe('Invalid configuration: OPS_PG_CONTAINER (invalid_type).');
    expect(failure({ ...BASE, OPS_PG_TOOLS: 'podman' })).toMatch(/^Invalid configuration: OPS_PG_TOOLS \(/);
  });

  it.each([
    ['without a password', 'postgres://physalis@db/physalis'],
    ['without a user', `postgres://:${SECRET}@db/physalis`],
    ['without a database', `postgres://physalis:${SECRET}@db`],
    ['of another protocol', `mysql://physalis:${SECRET}@db/physalis`],
    ['that is not a URL', 'this is not a URL'],
  ])('[ops:config] refuses the DATABASE_URL %s, without repeating the value', (_name, url) => {
    const message = failure({ ...BASE, DATABASE_URL: url });

    expect(message).toMatch(/^Invalid configuration: DATABASE_URL \((custom|invalid_format)\)\.$/);
    expect(message).not.toContain(SECRET);
  });

  it('[ops:config] only the database: the status does not require the key, the folder or the working folder', () => {
    expect(readDatabaseConfig({ DATABASE_URL: BASE.DATABASE_URL })).toMatchObject({ host: 'db.internal', name: 'physalis' });
    expect(() => readDatabaseConfig({})).toThrow('Invalid configuration: DATABASE_URL (invalid_type).');
  });

  it('[ops:config] the temporary API starts from apps/api of the same checkout, or from the absolute folder of OPS_API_DIR', () => {
    expect(DEFAULT_API_DIR).toBe(join(import.meta.dirname, '..', '..', 'api'));
    expect(readOpsConfig({ ...BASE, OPS_API_DIR: '/app/apps/api' }).apiDir).toBe('/app/apps/api');
    expect(failure({ ...BASE, OPS_API_DIR: 'apps/api' })).toBe('Invalid configuration: OPS_API_DIR (custom).');
  });

  it('[ops:config] without the destination folder: the process that does not write backups does not require it', () => {
    const withoutFolder = { ...BASE, BACKUP_FOLDER: undefined };

    expect(readOpsBaseConfig(withoutFolder)).toMatchObject({ workDir: '/var/lib/physalis-ops', masterKeyFile: '/run/secrets/master-key' });
    expect(failure(withoutFolder)).toBe('Invalid configuration: BACKUP_FOLDER (invalid_type).');
  });
});

const RECOVER_SECRET = 'secret-of-the-s3-that-never-leaves';
const S3_ENV = {
  RECOVER_S3_ENDPOINT: 'https://s3.example.test',
  RECOVER_S3_REGION: 'us-east-1',
  RECOVER_S3_BUCKET: 'backups-physalis',
  RECOVER_S3_ACCESS_KEY_ID: 'AKIAEXAMPLE',
  RECOVER_S3_SECRET_ACCESS_KEY: RECOVER_SECRET,
};

describe('disaster recovery configuration', () => {
  it('[ops:config] by folder, the destination is BACKUP_FOLDER', () => {
    expect(readRecoverConfig(BASE, 'folder')).toMatchObject({ base: { workDir: '/var/lib/physalis-ops' }, source: { kind: 'folder', folder: '/mnt/c/Backups/physalis' } });
  });

  it('[ops:config] by S3, the RECOVER_S3_* variables, without requiring the folder; empty prefix and host style by default', () => {
    const withoutFolder = { ...BASE, BACKUP_FOLDER: undefined };

    expect(readRecoverConfig({ ...withoutFolder, ...S3_ENV }, 's3').source).toEqual({
      kind: 's3',
      s3: { endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: 'backups-physalis', prefix: '', forcePathStyle: false, accessKeyId: 'AKIAEXAMPLE', secretAccessKey: RECOVER_SECRET },
    });
    expect(readRecoverConfig({ ...BASE, ...S3_ENV, RECOVER_S3_PREFIX: 'physalis/', RECOVER_S3_FORCE_PATH_STYLE: 'true' }, 's3').source).toMatchObject({ s3: { prefix: 'physalis/', forcePathStyle: true } });
  });

  it('[ops:config] incomplete or invalid S3 is refused only by names and codes, without the secret', () => {
    let message = '';
    try {
      readRecoverConfig({ ...BASE, ...S3_ENV, RECOVER_S3_ENDPOINT: 'https://s3.example.test/path', RECOVER_S3_BUCKET: undefined, RECOVER_S3_SECRET_ACCESS_KEY: `${RECOVER_SECRET} with space` }, 's3');
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }

    expect(message).toBe('Invalid configuration: RECOVER_S3_ENDPOINT (custom), RECOVER_S3_BUCKET (invalid_type), RECOVER_S3_SECRET_ACCESS_KEY (invalid_format).');
    expect(message).not.toContain(RECOVER_SECRET);
  });

  it('[ops:storage-config] without S3_ENDPOINT the storage is absent, even with the other variables', () => {
    expect(readOpsConfig(BASE).storage).toBeUndefined();
    expect(readOpsBaseConfig({ ...BASE, S3_BUCKET: 'physalis-attachments', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'b' }).storage).toBeUndefined();
    expect(readOpsConfig({ ...BASE, S3_ENDPOINT: '' }).storage).toBeUndefined();
  });

  it('[ops:storage-config] with the endpoint and the credentials, reads the configuration, with the default region', () => {
    const env = { ...BASE, S3_ENDPOINT: 'http://seaweedfs:8333', S3_BUCKET: 'physalis-attachments', S3_ACCESS_KEY_ID: 'key', S3_SECRET_ACCESS_KEY: 'secret-of-the-s3' };

    expect(readOpsBaseConfig(env).storage).toEqual({ endpoint: 'http://seaweedfs:8333', bucket: 'physalis-attachments', accessKeyId: 'key', secretAccessKey: 'secret-of-the-s3', region: 'us-east-1' });
    expect(readOpsConfig({ ...env, S3_REGION: 'sa-east-1' }).storage).toMatchObject({ region: 'sa-east-1' });
  });

  it('[ops:storage-config] with the endpoint and the rest incomplete, ConfigError only with names and codes', () => {
    const message = failure({ ...BASE, S3_ENDPOINT: 'http://seaweedfs:8333', S3_ACCESS_KEY_ID: 'key-that-never-leaves' });

    expect(message).toBe('Invalid configuration: S3_BUCKET (invalid_type), S3_SECRET_ACCESS_KEY (invalid_type).');
    expect(message).not.toContain('key-that-never-leaves');
    expect(failure({ ...BASE, S3_ENDPOINT: 'this is not URL', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 'secret-that-never-leaves' })).toBe(
      'Invalid configuration: S3_ENDPOINT (invalid_format).',
    );
  });
});
