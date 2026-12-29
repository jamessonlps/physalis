import { describe, expect, it } from 'vitest';
import { readStorageEnv } from './storage-config.ts';

const FULL = {
  S3_ENDPOINT: 'http://127.0.0.1:8333',
  S3_BUCKET: 'physalis-attachments',
  S3_ACCESS_KEY_ID: 'AKTEST0123456789',
  S3_SECRET_ACCESS_KEY: 'secret-that-never-leaks-in-the-error',
};

describe('[core:attachment-storage-env] the storage environment', () => {
  it('[core:attachment-storage-env] without S3_ENDPOINT (missing or empty) it stays off and ignores the rest, even if invalid', () => {
    expect(readStorageEnv({})).toEqual({ config: undefined, problems: [] });
    expect(readStorageEnv({ ...FULL, S3_ENDPOINT: '' })).toEqual({ config: undefined, problems: [] });
    expect(readStorageEnv({ S3_BUCKET: '', S3_ACCESS_KEY_ID: 'x', S3_REGION: '???' })).toEqual({ config: undefined, problems: [] });
  });

  it('[core:attachment-storage-env] with S3_ENDPOINT, reads the five variables and the default region is us-east-1', () => {
    expect(readStorageEnv(FULL)).toEqual({
      config: { endpoint: 'http://127.0.0.1:8333', bucket: 'physalis-attachments', accessKeyId: 'AKTEST0123456789', secretAccessKey: FULL.S3_SECRET_ACCESS_KEY, region: 'us-east-1' },
      problems: [],
    });
    expect(readStorageEnv({ ...FULL, S3_REGION: 'sa-east-1' }).config?.region).toBe('sa-east-1');
    expect(readStorageEnv({ ...FULL, S3_REGION: '' }).config?.region).toBe('us-east-1');
  });

  it('[core:attachment-storage-env] with S3_ENDPOINT, bucket and credentials are required, and empty counts as missing; the error carries only names', () => {
    for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
      const without = { ...FULL, [name]: undefined };
      expect(readStorageEnv(without)).toEqual({ config: undefined, problems: [`${name} (invalid_type)`] });
      expect(readStorageEnv({ ...FULL, [name]: '' }).problems).toEqual([`${name} (invalid_type)`]);
    }
    const result = readStorageEnv({ S3_ENDPOINT: FULL.S3_ENDPOINT });
    expect(result.problems).toEqual(['S3_BUCKET (invalid_type)', 'S3_ACCESS_KEY_ID (invalid_type)', 'S3_SECRET_ACCESS_KEY (invalid_type)']);
  });

  it('[core:attachment-storage-env] an endpoint that is not an http(s) URL is refused without repeating the value', () => {
    for (const endpoint of ['not-a-url', 'ftp://server:21']) {
      const result = readStorageEnv({ ...FULL, S3_ENDPOINT: endpoint });
      expect(result.config).toBeUndefined();
      expect(result.problems).toEqual(['S3_ENDPOINT (invalid_format)']);
      expect(JSON.stringify(result)).not.toContain(endpoint);
    }
    expect(JSON.stringify(readStorageEnv({ ...FULL, S3_BUCKET: undefined }))).not.toContain(FULL.S3_SECRET_ACCESS_KEY);
  });
});
