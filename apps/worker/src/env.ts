import {
  FILE_PENDING_TTL_DEFAULT_MINUTES,
  GITHUB_API_URL,
  readSecretsKeyEnv,
  readStorageEnv,
  SECRETS_KEY_ENV,
  type GithubConfig,
  type SecretsKey,
  type StorageConfig,
} from '@physalis/core';
import { AbsolutePathSchema, blankIsMissing, DatabaseUrlSchema, describeEnvIssues, EnvErrorBase, isHttpsOrLoopbackUrl } from '@physalis/contracts/env';
import { telemetryEnvShape, telemetryOptionsFromEnv } from '@physalis/telemetry';
import { checkAiEnv, type AiEnv } from '@physalis/ai';
import { z } from 'zod';

const HeartbeatEnv = z.object({
  WORKER_HEARTBEAT_FILE: AbsolutePathSchema.optional(),
  WORKER_HEARTBEAT_SECONDS: z.coerce.number().int().min(1).max(3600).default(15),
});

const Env = HeartbeatEnv.extend({
  DATABASE_URL: DatabaseUrlSchema,
  WORKER_STOP_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(20),
  WORKER_TICK_SECONDS: z.coerce.number().int().min(1).max(3600).optional(),
  FILE_PENDING_TTL_MINUTES: z.coerce.number().int().min(1).max(10_080).default(FILE_PENDING_TTL_DEFAULT_MINUTES),
  GITHUB_API_URL: z.string().optional().transform(blankIsMissing).pipe(z.url().refine(isHttpsOrLoopbackUrl).default(GITHUB_API_URL)),
  ...telemetryEnvShape('physalis-worker'),
});

export interface HeartbeatSettings {
  readonly file: string | undefined;
  readonly intervalSeconds: number;
}

export interface WorkerJobSettings {
  readonly storage?: StorageConfig;
  readonly pendingTtlMinutes: number;
  readonly github: GithubConfig;
  readonly secretsKey?: SecretsKey;
}

export interface WorkerEnv {
  readonly databaseUrl: string;
  readonly heartbeat: HeartbeatSettings;
  readonly stopTimeoutSeconds: number;
  readonly tickSeconds: number | undefined;
  readonly jobs: WorkerJobSettings;
  readonly telemetry: {
    readonly serviceName: string;
    readonly environment: string;
    readonly otlpEndpoint: string;
    readonly enabled: boolean;
  };
  readonly ai: AiEnv;
}

export class EnvError extends EnvErrorBase {
  override readonly name = 'EnvError';
  constructor(problems: readonly string[]) {
    super('Invalid environment', problems);
  }
}

export function readHeartbeatEnv(source: Readonly<Record<string, string | undefined>>): HeartbeatSettings {
  const result = HeartbeatEnv.safeParse(source);
  if (!result.success) throw new EnvError(describeEnvIssues(result.error.issues));
  return { file: result.data.WORKER_HEARTBEAT_FILE, intervalSeconds: result.data.WORKER_HEARTBEAT_SECONDS };
}

function secretsKeyOf(source: Readonly<Record<string, string | undefined>>): SecretsKey | undefined | null {
  try {
    return readSecretsKeyEnv(source);
  } catch {
    return null;
  }
}

export function readWorkerEnv(source: Readonly<Record<string, string | undefined>>): WorkerEnv {
  const result = Env.safeParse(source);
  const storage = readStorageEnv(source);
  const ai = checkAiEnv(source);
  const secretsKey = secretsKeyOf(source);
  if (!result.success || storage.problems.length > 0 || !ai.ok || secretsKey === null) {
    const problems = [
      ...(result.success ? [] : describeEnvIssues(result.error.issues)),
      ...storage.problems,
      ...(ai.ok ? [] : ai.variables.map((name) => `${name} (invalid)`)),
      ...(secretsKey === null ? [`${SECRETS_KEY_ENV} (invalid)`] : []),
    ];
    throw new EnvError(problems);
  }
  const env = result.data;
  return {
    databaseUrl: env.DATABASE_URL,
    heartbeat: { file: env.WORKER_HEARTBEAT_FILE, intervalSeconds: env.WORKER_HEARTBEAT_SECONDS },
    stopTimeoutSeconds: env.WORKER_STOP_TIMEOUT_SECONDS,
    tickSeconds: env.WORKER_TICK_SECONDS,
    jobs: {
      ...(storage.config === undefined ? {} : { storage: storage.config }),
      pendingTtlMinutes: env.FILE_PENDING_TTL_MINUTES,
      github: { apiUrl: env.GITHUB_API_URL },
      ...(secretsKey === undefined ? {} : { secretsKey }),
    },
    telemetry: telemetryOptionsFromEnv(env),
    ai: ai.env,
  };
}
