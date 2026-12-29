import { readAiEnv } from '@physalis/ai';
import { describe, expect, it } from 'vitest';
import { EnvError, readHeartbeatEnv, readWorkerEnv } from './env.ts';

const PASSWORD = 'secret-password-9f8e7d';
const BASE = { DATABASE_URL: `postgres://physalis:${PASSWORD}@127.0.0.1:5432/physalis` };

describe('[worker:config] worker environment', () => {
  it('[worker:config] only DATABASE_URL is required, and each variable has its default', () => {
    const env = readWorkerEnv(BASE);

    expect(env).toEqual({
      databaseUrl: BASE.DATABASE_URL,
      heartbeat: { file: undefined, intervalSeconds: 15 },
      stopTimeoutSeconds: 20,
      tickSeconds: undefined,
      jobs: { pendingTtlMinutes: 360, github: { apiUrl: 'https://api.github.com' } },
      telemetry: { serviceName: 'physalis-worker', environment: 'dev', otlpEndpoint: 'http://127.0.0.1:4318', enabled: false },
      ai: readAiEnv({}),
    });
  });

  it('[worker:config] reads the heartbeat, the stop timeout and the telemetry when they come from the environment', () => {
    const env = readWorkerEnv({
      ...BASE,
      WORKER_HEARTBEAT_FILE: '/run/physalis/worker.heartbeat',
      WORKER_HEARTBEAT_SECONDS: '2',
      WORKER_STOP_TIMEOUT_SECONDS: '30',
      TELEMETRY_ENABLED: 'true',
      OTEL_DEPLOYMENT_ENVIRONMENT: 'e2e',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4999',
      OTEL_SERVICE_NAME: 'other-name',
    });

    expect(env.heartbeat).toEqual({ file: '/run/physalis/worker.heartbeat', intervalSeconds: 2 });
    expect(env.stopTimeoutSeconds).toBe(30);
    expect(env.telemetry).toEqual({ serviceName: 'other-name', environment: 'e2e', otlpEndpoint: 'http://127.0.0.1:4999', enabled: true });
  });

  it('[worker:config] a relative heartbeat path is rejected, and the error names the variable without repeating values', () => {
    const attempt = () => readWorkerEnv({ ...BASE, WORKER_HEARTBEAT_FILE: 'heartbeat/relative-file' });

    expect(attempt).toThrow(EnvError);
    expect(attempt).toThrow('Invalid environment: WORKER_HEARTBEAT_FILE (custom).');
    expect(attempt).not.toThrow(/relative-file/);
  });

  it('[worker:config] the error never carries the DATABASE_URL value, neither when it is missing nor when it is invalid', () => {
    for (const DATABASE_URL of [undefined, `postgres://physalis:${PASSWORD}@127.0.0.1:bad-port/physalis`, `mysql://physalis:${PASSWORD}@127.0.0.1/physalis`]) {
      const attempt = () => readWorkerEnv({ DATABASE_URL, WORKER_HEARTBEAT_SECONDS: '0' });

      expect(attempt).toThrow(EnvError);
      expect(attempt).toThrow(/DATABASE_URL/);
      expect(attempt).toThrow(/WORKER_HEARTBEAT_SECONDS/);
      expect(attempt).not.toThrow(new RegExp(PASSWORD));
    }
  });

  it('[worker:e2e-tick] WORKER_TICK_SECONDS is optional, accepts 1 to 3600, and outside that range the error names the variable without repeating values', () => {
    expect(readWorkerEnv(BASE).tickSeconds).toBeUndefined();
    expect(readWorkerEnv({ ...BASE, WORKER_TICK_SECONDS: '1' }).tickSeconds).toBe(1);
    expect(readWorkerEnv({ ...BASE, WORKER_TICK_SECONDS: '3600' }).tickSeconds).toBe(3600);

    for (const value of ['0', '3601', '1.5', 'too-fast-7731']) {
      const attempt = () => readWorkerEnv({ ...BASE, WORKER_TICK_SECONDS: value });

      expect(attempt, value).toThrow(EnvError);
      expect(attempt, value).toThrow(/WORKER_TICK_SECONDS/);
      expect(attempt, value).not.toThrow(new RegExp(value.replace('.', '\\.')));
    }
  });

  it('[worker:config] the health command reads only the heartbeat, without requiring the database', () => {
    expect(readHeartbeatEnv({})).toEqual({ file: undefined, intervalSeconds: 15 });
    expect(readHeartbeatEnv({ WORKER_HEARTBEAT_FILE: '/tmp/worker.heartbeat', WORKER_HEARTBEAT_SECONDS: '4' })).toEqual({
      file: '/tmp/worker.heartbeat',
      intervalSeconds: 4,
    });
    expect(() => readHeartbeatEnv({ WORKER_HEARTBEAT_FILE: 'relative' })).toThrow(/WORKER_HEARTBEAT_FILE/);
  });
});

describe('[worker:env-storage] file storage and the cleanup deadline', () => {
  const S3 = { S3_ENDPOINT: 'http://seaweedfs:8333', S3_BUCKET: 'physalis-attachments', S3_ACCESS_KEY_ID: 'AKTEST0123456789', S3_SECRET_ACCESS_KEY: 'secret-of-s3-9f8e7d6c' };

  it('[worker:env-storage] without S3_ENDPOINT it stays off and ignores the rest; with it, it reads the bucket, the credentials and the region (default us-east-1)', () => {
    expect(readWorkerEnv(BASE).jobs.storage).toBeUndefined();
    expect(readWorkerEnv({ ...BASE, S3_BUCKET: '', S3_REGION: '???' }).jobs.storage).toBeUndefined();
    expect(readWorkerEnv({ ...BASE, ...S3 }).jobs.storage).toEqual({
      endpoint: S3.S3_ENDPOINT,
      bucket: S3.S3_BUCKET,
      accessKeyId: S3.S3_ACCESS_KEY_ID,
      secretAccessKey: S3.S3_SECRET_ACCESS_KEY,
      region: 'us-east-1',
    });
    expect(readWorkerEnv({ ...BASE, ...S3, S3_REGION: 'sa-east-1' }).jobs.storage?.region).toBe('sa-east-1');
  });

  it('[worker:env-storage] with S3_ENDPOINT, the bucket and the credentials are required (empty counts as missing), and the error carries only the names', () => {
    for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
      for (const value of [undefined, '']) {
        const attempt = () => readWorkerEnv({ ...BASE, ...S3, [name]: value });

        expect(attempt).toThrow(EnvError);
        expect(attempt).toThrow(new RegExp(name));
        expect(attempt).not.toThrow(new RegExp(S3.S3_SECRET_ACCESS_KEY));
      }
    }
    const both = () => readWorkerEnv({ DATABASE_URL: undefined, S3_ENDPOINT: S3.S3_ENDPOINT });
    expect(both).toThrow(/DATABASE_URL/);
    expect(both).toThrow(/S3_BUCKET/);
  });

  it('[worker:env-storage] FILE_PENDING_TTL_MINUTES defaults to 360 and accepts 1 to 10080; outside that range the error names the variable without the value', () => {
    expect(readWorkerEnv(BASE).jobs.pendingTtlMinutes).toBe(360);
    expect(readWorkerEnv({ ...BASE, FILE_PENDING_TTL_MINUTES: '1' }).jobs.pendingTtlMinutes).toBe(1);
    expect(readWorkerEnv({ ...BASE, FILE_PENDING_TTL_MINUTES: '10080' }).jobs.pendingTtlMinutes).toBe(10_080);
    for (const value of ['0', '10081', '1.5', 'a lot of time-7731']) {
      const attempt = () => readWorkerEnv({ ...BASE, FILE_PENDING_TTL_MINUTES: value });

      expect(attempt, value).toThrow(EnvError);
      expect(attempt, value).toThrow(/FILE_PENDING_TTL_MINUTES/);
      expect(attempt, value).not.toThrow(new RegExp(value.replace('.', '\\.')));
    }
  });
});

describe('[worker:ai-env] the worker AI environment', () => {
  const KEY = 'random-key-3c9a71';

  it('[worker:ai-env] reads the AI settings the same way the API does: mode, keys and the embedding models', () => {
    expect(readWorkerEnv(BASE).ai.embedding).toEqual({ cloud: null, local: null });
    const env = readWorkerEnv({ ...BASE, AI_PROVIDER: 'auto', OPENAI_API_KEY: KEY, AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small' });
    expect(env.ai).toEqual(readAiEnv({ AI_PROVIDER: 'auto', OPENAI_API_KEY: KEY, AI_EMBEDDING_MODEL: 'openai/text-embedding-3-small' }));
    expect(readWorkerEnv({ ...BASE, AI_PROVIDER: 'fake' }).ai.embedding.cloud?.provider).toBe('fake');
  });

  it('[worker:ai-env] an invalid AI variable stops the boot, and the error lists only the names, together with the other problems', () => {
    const attempt = () => readWorkerEnv({ ...BASE, AI_EMBEDDING_MODEL: 'openai/nonexistent-model-55', OPENAI_API_KEY: `${KEY} with space` });
    expect(attempt).toThrow(EnvError);
    expect(attempt).toThrow(/OPENAI_API_KEY \(invalid\), AI_EMBEDDING_MODEL \(invalid\)/);
    expect(attempt).not.toThrow(/nonexistent-model-55/);
    expect(attempt).not.toThrow(new RegExp(KEY));

    const both = () => readWorkerEnv({ AI_PROVIDER: 'none-provider-12' });
    expect(both).toThrow(/DATABASE_URL .*AI_PROVIDER \(invalid\)/);
    expect(both).not.toThrow(/none-provider-12/);
  });
});

describe('[worker:github-env] the secrets key and GitHub', () => {
  const SECRETS = Buffer.alloc(32, 7).toString('base64');

  it('[worker:github-env] reads the secrets key as the API does and the GitHub address, https or loopback, with the public API by default', () => {
    expect(readWorkerEnv({ ...BASE, SECRETS_KEY: '' }).jobs.secretsKey).toBeUndefined();
    expect(readWorkerEnv({ ...BASE, SECRETS_KEY: SECRETS }).jobs.secretsKey).toBeDefined();
    expect(readWorkerEnv({ ...BASE, GITHUB_API_URL: '' }).jobs.github.apiUrl).toBe('https://api.github.com');
    expect(readWorkerEnv({ ...BASE, GITHUB_API_URL: 'http://127.0.0.1:4010' }).jobs.github.apiUrl).toBe('http://127.0.0.1:4010');
  });

  it('[worker:github-env] an invalid secrets key or a plain http address outside the machine stop the boot, naming only the variables', () => {
    const attempt = () => readWorkerEnv({ ...BASE, SECRETS_KEY: 'too-short-81', GITHUB_API_URL: 'http://github.example.com' });
    expect(attempt).toThrow(EnvError);
    expect(attempt).toThrow(/GITHUB_API_URL .*SECRETS_KEY \(invalid\)/);
    expect(attempt).not.toThrow(/too-short-81/);
  });
});
