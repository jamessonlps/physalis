import { checkAiEnv } from '@physalis/ai';
import {
  blankIsMissing,
  DatabaseUrlSchema,
  describeEnvIssues,
  EnvErrorBase,
  originListSchema,
} from '@physalis/contracts/env';
import { readSecretsKeyEnv, readStorageEnv, SECRETS_KEY_ENV, type SecretsKey, type StorageConfig } from '@physalis/core';
import type { AiEnv } from '@physalis/ai';
import { telemetryEnvShape, telemetryOptionsFromEnv } from '@physalis/telemetry';
import { z } from 'zod';
import type { AppConfig, GoogleConfig } from './deps.ts';
import { isProviderUrl } from './provider-url.ts';

const LangfuseKey = z.string().optional().transform(blankIsMissing).pipe(z.string().regex(/^\S{1,512}$/).optional());

const GoogleCredential = z.string().optional().transform(blankIsMissing).pipe(z.string().regex(/^\S{1,512}$/).optional());

const Env = z.object({
  DATABASE_URL: DatabaseUrlSchema,
  API_HOST: z.union([z.ipv4(), z.ipv6()]).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  ALLOWED_ORIGINS: originListSchema({ default: 'http://localhost:5173', min: 1 }),
  COOKIE_SECURE: z.stringbool().default(false),
  API_VALIDATE_RESPONSES: z.stringbool().default(true),
  MCP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(120),
  MCP_RESPONSE_TOKEN_LIMIT: z.coerce.number().int().min(200).max(100_000).default(8000),
  MCP_ALLOWED_ORIGINS: originListSchema(),
  ...telemetryEnvShape('physalis-api'),
  LANGFUSE_PUBLIC_KEY: LangfuseKey,
  LANGFUSE_SECRET_KEY: LangfuseKey,
  LANGFUSE_BASE_URL: z.string().optional().transform(blankIsMissing).pipe(z.url({ protocol: /^https?$/ }).default('https://cloud.langfuse.com')),
  GOOGLE_CLIENT_ID: GoogleCredential,
  GOOGLE_CLIENT_SECRET: GoogleCredential,
  GOOGLE_ISSUER: z
    .string()
    .optional()
    .transform(blankIsMissing)
    .pipe(z.url().refine(isProviderUrl).default('https://accounts.google.com')),
}).superRefine((env, ctx) => {
  if (env.LANGFUSE_PUBLIC_KEY === undefined && env.LANGFUSE_SECRET_KEY !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['LANGFUSE_PUBLIC_KEY'], message: 'missing with LANGFUSE_SECRET_KEY' });
  }
  if (env.LANGFUSE_SECRET_KEY === undefined && env.LANGFUSE_PUBLIC_KEY !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['LANGFUSE_SECRET_KEY'], message: 'missing with LANGFUSE_PUBLIC_KEY' });
  }
  if (env.GOOGLE_CLIENT_ID === undefined && env.GOOGLE_CLIENT_SECRET !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['GOOGLE_CLIENT_ID'], message: 'missing with GOOGLE_CLIENT_SECRET' });
  }
  if (env.GOOGLE_CLIENT_SECRET === undefined && env.GOOGLE_CLIENT_ID !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['GOOGLE_CLIENT_SECRET'], message: 'missing with GOOGLE_CLIENT_ID' });
  }
});

export interface ApiEnv {
  readonly databaseUrl: string;
  readonly ai: AiEnv;
  readonly host: string;
  readonly port: number;
  readonly config: AppConfig;
  readonly storage: StorageConfig | undefined;
  readonly secretsKey: SecretsKey | undefined;
  readonly telemetry: {
    readonly serviceName: string;
    readonly environment: string;
    readonly otlpEndpoint: string;
    readonly enabled: boolean;
    readonly langfuse?: { readonly baseUrl: string; readonly publicKey: string; readonly secretKey: string };
  };
}

export class EnvError extends EnvErrorBase {
  override readonly name = 'EnvError';
  constructor(problems: readonly string[]) {
    super('Invalid environment', problems);
  }
}

function secretsKeyOf(source: Readonly<Record<string, string | undefined>>): SecretsKey | undefined | null {
  try {
    return readSecretsKeyEnv(source);
  } catch {
    return null;
  }
}

export function readEnv(source: Readonly<Record<string, string | undefined>>): ApiEnv {
  const result = Env.safeParse(source);
  const problems = result.success ? [] : describeEnvIssues(result.error.issues);
  const ai = checkAiEnv(source);
  if (!ai.ok) problems.push(...ai.variables.map((name) => `${name} (invalid)`));
  const storage = readStorageEnv(source);
  problems.push(...storage.problems);
  const secretsKey = secretsKeyOf(source);
  if (secretsKey === null) problems.push(`${SECRETS_KEY_ENV} (invalid)`);
  if (!result.success || !ai.ok || storage.problems.length > 0 || secretsKey === null) throw new EnvError(problems);
  const env = result.data;
  const langfuse =
    env.LANGFUSE_PUBLIC_KEY !== undefined && env.LANGFUSE_SECRET_KEY !== undefined
      ? { baseUrl: env.LANGFUSE_BASE_URL, publicKey: env.LANGFUSE_PUBLIC_KEY, secretKey: env.LANGFUSE_SECRET_KEY }
      : undefined;
  const firstOrigin = env.ALLOWED_ORIGINS[0];
  const google: GoogleConfig | null =
    env.GOOGLE_CLIENT_ID !== undefined && env.GOOGLE_CLIENT_SECRET !== undefined
      ? {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          issuer: env.GOOGLE_ISSUER,
          redirectUri: `${firstOrigin}/api/auth/google/callback`,
          secureCookie: firstOrigin.startsWith('https:'),
        }
      : null;
  return {
    databaseUrl: env.DATABASE_URL,
    ai: ai.env,
    storage: storage.config,
    secretsKey,
    host: env.API_HOST,
    port: env.API_PORT,
    config: {
      allowedOrigins: env.ALLOWED_ORIGINS,
      secureCookies: env.COOKIE_SECURE,
      validateResponses: env.API_VALIDATE_RESPONSES,
      mcp: {
        rateLimitPerMinute: env.MCP_RATE_LIMIT_PER_MINUTE,
        responseTokenLimit: env.MCP_RESPONSE_TOKEN_LIMIT,
        allowedOrigins: env.MCP_ALLOWED_ORIGINS,
      },
      google,
    },
    telemetry: {
      ...telemetryOptionsFromEnv(env),
      ...(langfuse === undefined ? {} : { langfuse }),
    },
  };
}
