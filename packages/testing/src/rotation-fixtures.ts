import { queryRows } from './ops-fixtures.ts';

export interface StoredS3Settings {
  readonly kind: 'folder' | 's3';
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly accessKeyId: string;
  readonly secretSealed: string;
}

export async function storeBackupS3Settings(databaseUrl: string, settings: StoredS3Settings): Promise<void> {
  await queryRows(
    databaseUrl,
    `INSERT INTO backup_settings (singleton, destination_kind, s3_endpoint, s3_region, s3_bucket, s3_prefix, s3_force_path_style, s3_access_key_id, s3_secret_sealed)
     VALUES (true, $1, $2, $3, $4, $5, true, $6, $7)
     ON CONFLICT (singleton) DO UPDATE SET destination_kind = excluded.destination_kind, s3_endpoint = excluded.s3_endpoint,
       s3_region = excluded.s3_region, s3_bucket = excluded.s3_bucket, s3_prefix = excluded.s3_prefix,
       s3_force_path_style = excluded.s3_force_path_style, s3_access_key_id = excluded.s3_access_key_id, s3_secret_sealed = excluded.s3_secret_sealed`,
    [settings.kind, settings.endpoint, settings.region, settings.bucket, settings.prefix, settings.accessKeyId, settings.secretSealed],
  );
}

export async function replaceBackupSealedSecret(databaseUrl: string, secretSealed: string): Promise<void> {
  await queryRows(databaseUrl, 'UPDATE backup_settings SET s3_secret_sealed = $1', [secretSealed]);
}

export async function backupKeyState(databaseUrl: string): Promise<{ readonly keyId: string | null; readonly publicKey: string | null; readonly secretSealed: string | null }> {
  const [row] = await queryRows(databaseUrl, 'SELECT ops_key_id, ops_public_key, s3_secret_sealed FROM backup_settings');
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  return { keyId: text(row?.['ops_key_id']), publicKey: text(row?.['ops_public_key']), secretSealed: text(row?.['s3_secret_sealed']) };
}
