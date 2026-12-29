import { blankIsMissing, describeEnvIssues } from '@physalis/contracts/env';
import { z } from 'zod';

export interface StorageLog {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface StorageConfig {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
  readonly retryDelaysMs?: readonly number[];
  readonly requestTimeoutMs?: number;
  readonly uploadTimeoutMs?: number;
  readonly log?: StorageLog;
}

const StorageEnv = z.object({
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_REGION: z.string().min(1).default('us-east-1'),
});

export interface StorageEnvResult {
  readonly config: StorageConfig | undefined;
  readonly problems: readonly string[];
}

export function readStorageEnv(source: Readonly<Record<string, string | undefined>>): StorageEnvResult {
  if (blankIsMissing(source['S3_ENDPOINT']) === undefined) return { config: undefined, problems: [] };
  const parsed = StorageEnv.safeParse({
    S3_ENDPOINT: blankIsMissing(source['S3_ENDPOINT']),
    S3_BUCKET: blankIsMissing(source['S3_BUCKET']),
    S3_ACCESS_KEY_ID: blankIsMissing(source['S3_ACCESS_KEY_ID']),
    S3_SECRET_ACCESS_KEY: blankIsMissing(source['S3_SECRET_ACCESS_KEY']),
    S3_REGION: blankIsMissing(source['S3_REGION']),
  });
  if (!parsed.success) return { config: undefined, problems: describeEnvIssues(parsed.error.issues) };
  const env = parsed.data;
  return {
    config: {
      endpoint: env.S3_ENDPOINT,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      region: env.S3_REGION,
    },
    problems: [],
  };
}
