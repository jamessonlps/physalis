import { DatabaseUrlSchema, describeEnvIssues, EnvErrorBase, originListSchema } from '@physalis/contracts/env';
import { telemetryEnvShape, telemetryOptionsFromEnv } from '@physalis/telemetry';
import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: DatabaseUrlSchema,
  ALLOWED_ORIGINS: originListSchema(),
  COLLAB_PORT: z.coerce.number().int().min(1).max(65535).default(3002),
  COLLAB_HOST: z.string().min(1).default('127.0.0.1'),
  COLLAB_DEBOUNCE_MS: z.coerce.number().int().min(10).max(60_000).default(2000),
  COLLAB_IDLE_UNLOAD_SECONDS: z.coerce.number().int().min(1).max(86_400).default(600),
  COLLAB_STOP_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(600).default(20),
  ...telemetryEnvShape('physalis-collab'),
});

export interface CollabEnv {
  readonly databaseUrl: string;
  readonly allowedOrigins: readonly string[];
  readonly port: number;
  readonly host: string;
  readonly debounceMs: number;
  readonly idleUnloadSeconds: number;
  readonly stopTimeoutSeconds: number;
  readonly telemetry: {
    readonly serviceName: string;
    readonly environment: string;
    readonly otlpEndpoint: string;
    readonly enabled: boolean;
  };
}

export class EnvError extends EnvErrorBase {
  override readonly name = 'EnvError';
  constructor(problems: readonly string[]) {
    super('Invalid environment', problems);
  }
}

export function readCollabEnv(source: Readonly<Record<string, string | undefined>>): CollabEnv {
  const result = Env.safeParse(source);
  if (!result.success) throw new EnvError(describeEnvIssues(result.error.issues));
  const env = result.data;
  return {
    databaseUrl: env.DATABASE_URL,
    allowedOrigins: env.ALLOWED_ORIGINS,
    port: env.COLLAB_PORT,
    host: env.COLLAB_HOST,
    debounceMs: env.COLLAB_DEBOUNCE_MS,
    idleUnloadSeconds: env.COLLAB_IDLE_UNLOAD_SECONDS,
    stopTimeoutSeconds: env.COLLAB_STOP_TIMEOUT_SECONDS,
    telemetry: telemetryOptionsFromEnv(env),
  };
}
