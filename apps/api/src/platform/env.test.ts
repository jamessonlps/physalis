import { readAiEnv } from '@physalis/ai';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { EnvError, readEnv } from './env.ts';

const DATABASE_URL = 'postgres://physalis:database-secret@127.0.0.1:5432/physalis';

describe('API environment', () => {
  it('with only DATABASE_URL, it uses the defaults: port 3001, the web origin, cookie without Secure, check on, telemetry off', () => {
    const env = readEnv({ DATABASE_URL });

    expect(env).toEqual({
      databaseUrl: DATABASE_URL,
      ai: readAiEnv({}),
      storage: undefined,
      host: '127.0.0.1',
      port: 3001,
      config: {
        allowedOrigins: ['http://localhost:5173'],
        secureCookies: false,
        validateResponses: true,
        mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] },
        google: null,
      },
      telemetry: { serviceName: 'physalis-api', environment: 'dev', otlpEndpoint: 'http://127.0.0.1:4318', enabled: false },
    });
  });

  it('reads every variable, with the telemetry names of .env.example', () => {
    const env = readEnv({
      DATABASE_URL,
      API_HOST: '0.0.0.0',
      API_PORT: '4010',
      ALLOWED_ORIGINS: 'https://app.example.test, http://localhost:5173/',
      COOKIE_SECURE: 'true',
      API_VALIDATE_RESPONSES: 'false',
      MCP_RATE_LIMIT_PER_MINUTE: '30',
      MCP_RESPONSE_TOKEN_LIMIT: '4000',
      MCP_ALLOWED_ORIGINS: 'https://client.example.test',
      TELEMETRY_ENABLED: 'true',
      OTEL_DEPLOYMENT_ENVIRONMENT: 'staging',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel.example.test:4318',
      OTEL_SERVICE_NAME: 'api-test',
    });

    expect(env.host).toBe('0.0.0.0');
    expect(env.port).toBe(4010);
    expect(env.config).toEqual({
      allowedOrigins: ['https://app.example.test', 'http://localhost:5173'],
      secureCookies: true,
      validateResponses: false,
      mcp: { rateLimitPerMinute: 30, responseTokenLimit: 4000, allowedOrigins: ['https://client.example.test'] },
      google: null,
    });
    expect(env.telemetry).toEqual({
      serviceName: 'api-test',
      environment: 'staging',
      otlpEndpoint: 'http://otel.example.test:4318',
      enabled: true,
    });
  });

  it.each([
    ['without DATABASE_URL', {}, 'DATABASE_URL'],
    ['with a DATABASE_URL of another protocol', { DATABASE_URL: 'mysql://u:database-secret@h/db' }, 'DATABASE_URL'],
    ['with a port out of range', { DATABASE_URL, API_PORT: '70000' }, 'API_PORT'],
    ['with a port that is not a number', { DATABASE_URL, API_PORT: 'abc' }, 'API_PORT'],
    ['with an origin that is not a URL', { DATABASE_URL, ALLOWED_ORIGINS: 'localhost' }, 'ALLOWED_ORIGINS'],
    ['with an empty list of origins', { DATABASE_URL, ALLOWED_ORIGINS: '' }, 'ALLOWED_ORIGINS'],
    ['with an invalid boolean', { DATABASE_URL, COOKIE_SECURE: 'maybe' }, 'COOKIE_SECURE'],
    ['with the MCP request limit at zero', { DATABASE_URL, MCP_RATE_LIMIT_PER_MINUTE: '0' }, 'MCP_RATE_LIMIT_PER_MINUTE'],
    ['with the MCP token limit below the minimum', { DATABASE_URL, MCP_RESPONSE_TOKEN_LIMIT: '50' }, 'MCP_RESPONSE_TOKEN_LIMIT'],
    ['with an invalid OTLP endpoint', { DATABASE_URL, OTEL_EXPORTER_OTLP_ENDPOINT: 'ftp://x' }, 'OTEL_EXPORTER_OTLP_ENDPOINT'],
  ])('environment %s is refused, naming the variable, without showing values', (_name, source, variable) => {
    const attempt = () => readEnv(source);

    expect(attempt).toThrow(EnvError);
    expect(attempt).toThrow(variable);
    expect(attempt).not.toThrow(/database-secret/);
  });

  it.each(['127.0.0.1', '0.0.0.0', '::', '::1'])('[api:api-host] API_HOST=%s is accepted as a literal IP', (host) => {
    expect(readEnv({ DATABASE_URL, API_HOST: host }).host).toBe(host);
  });

  it('[api:api-host] without API_HOST, the API listens only on 127.0.0.1', () => {
    expect(readEnv({ DATABASE_URL }).host).toBe('127.0.0.1');
  });

  it.each(['localhost', 'api.example.test', '256.0.0.1', '0.0.0.0:3001'])(
    '[api:api-host] API_HOST=%s (invalid host name or IP) is refused, naming the variable and without showing the value',
    (host) => {
      const attempt = () => readEnv({ DATABASE_URL, API_HOST: host });

      expect(attempt).toThrow(EnvError);
      expect(attempt).toThrow('API_HOST');
      expect(attempt).not.toThrow(host);
    },
  );

  it.each([
    ['true', true],
    ['false', false],
    ['1', true],
    ['0', false],
  ])('COOKIE_SECURE=%s gives %s', (value, expected) => {
    expect(readEnv({ DATABASE_URL, COOKIE_SECURE: value }).config.secureCookies).toBe(expected);
  });
  it('[api:ai-env] reads the AI environment and the Langfuse keys, and Langfuse only exists with both', () => {
    const env = readEnv({
      DATABASE_URL,
      AI_PROVIDER: 'fake',
      AI_DAILY_LIMIT_USD: '3.5',
      AI_MAX_IN_FLIGHT: '2',
      LANGFUSE_PUBLIC_KEY: 'pk-lf-random-1',
      LANGFUSE_SECRET_KEY: 'sk-lf-random-2',
    });
    expect(env.ai).toMatchObject({ provider: 'fake', dailyLimitMicros: 3_500_000, maxInFlight: 2 });
    expect(env.telemetry.langfuse).toEqual({ baseUrl: 'https://cloud.langfuse.com', publicKey: 'pk-lf-random-1', secretKey: 'sk-lf-random-2' });

    const own = readEnv({ DATABASE_URL, LANGFUSE_PUBLIC_KEY: 'pk-1', LANGFUSE_SECRET_KEY: 'sk-1', LANGFUSE_BASE_URL: 'http://127.0.0.1:3000' });
    expect(own.telemetry.langfuse?.baseUrl).toBe('http://127.0.0.1:3000');
    const blank = readEnv({ DATABASE_URL, LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '', LANGFUSE_BASE_URL: '' });
    expect(blank.telemetry).not.toHaveProperty('langfuse');
    expect(readEnv({ DATABASE_URL }).telemetry).not.toHaveProperty('langfuse');
  });

  it('[api:ai-env] an invalid AI or Langfuse variable brings the boot down, with only the names, never the values', () => {
    const secret = 'secret-that-must-not-leak';
    const attempts: [Record<string, string>, string[]][] = [
      [{ AI_PROVIDER: 'mistral' }, ['AI_PROVIDER']],
      [{ ANTHROPIC_API_KEY: `with space ${secret}` }, ['ANTHROPIC_API_KEY']],
      [{ AI_DAILY_LIMIT_USD: `-${secret}`, AI_MAX_STEPS: '99' }, ['AI_DAILY_LIMIT_USD', 'AI_MAX_STEPS']],
      [{ LANGFUSE_PUBLIC_KEY: secret }, ['LANGFUSE_SECRET_KEY']],
      [{ LANGFUSE_SECRET_KEY: secret }, ['LANGFUSE_PUBLIC_KEY']],
      [{ LANGFUSE_PUBLIC_KEY: `with space ${secret}`, LANGFUSE_SECRET_KEY: secret }, ['LANGFUSE_PUBLIC_KEY']],
      [{ LANGFUSE_BASE_URL: `ftp://${secret}` }, ['LANGFUSE_BASE_URL']],
    ];
    for (const [extra, names] of attempts) {
      let message = '';
      try {
        readEnv({ DATABASE_URL, ...extra });
      } catch (error) {
        if (!(error instanceof EnvError)) throw error;
        message = error.message;
      }
      expect(message, JSON.stringify(extra)).not.toBe('');
      for (const name of names) expect(message).toContain(name);
      expect(message).not.toContain(secret);
      expect(message).not.toContain(DATABASE_URL);
    }
  });

  it('[api:env-secrets-key] SECRETS_KEY missing or empty leaves the key out; a valid one becomes the key; an invalid one brings the boot down, naming only the variable', () => {
    expect(readEnv({ DATABASE_URL }).secretsKey).toBeUndefined();
    expect(readEnv({ DATABASE_URL, SECRETS_KEY: '' }).secretsKey).toBeUndefined();
    expect(readEnv({ DATABASE_URL, SECRETS_KEY: randomBytes(32).toString('base64') }).secretsKey?.fingerprint).toMatch(/^[0-9a-f]{32}$/);

    const invalid = randomBytes(20).toString('base64');
    const failure = (() => {
      try {
        readEnv({ DATABASE_URL, SECRETS_KEY: invalid });
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(failure).toBeInstanceOf(EnvError);
    expect(failure).toMatchObject({ message: 'Invalid environment: SECRETS_KEY (invalid).' });
    expect(String(failure)).not.toContain(invalid);
  });

  it('[api:ai-env] the environment error puts the API\'s and the AI\'s problems into a single message', () => {
    expect(() => readEnv({ API_PORT: '0', AI_MAX_STEPS: '0' })).toThrow(/DATABASE_URL.*API_PORT.*AI_MAX_STEPS \(invalid\)/);
  });

  describe('[api:env-storage] file storage', () => {
    const S3 = { S3_ENDPOINT: 'http://127.0.0.1:8333', S3_BUCKET: 'physalis-attachments', S3_ACCESS_KEY_ID: 'AKTEST0123456789', S3_SECRET_ACCESS_KEY: 'secret-of-s3-9f8e7d6c' };

    it('[api:env-storage] without S3_ENDPOINT, storage stays off and the other variables are ignored, even if they are empty or invalid', () => {
      expect(readEnv({ DATABASE_URL }).storage).toBeUndefined();
      expect(readEnv({ DATABASE_URL, S3_ENDPOINT: '', S3_BUCKET: 'x' }).storage).toBeUndefined();
      expect(readEnv({ DATABASE_URL, S3_BUCKET: '', S3_ACCESS_KEY_ID: '', S3_REGION: '???' }).storage).toBeUndefined();
    });

    it('[api:env-storage] with S3_ENDPOINT, it reads the bucket, the credentials and the region (default us-east-1)', () => {
      expect(readEnv({ DATABASE_URL, ...S3 }).storage).toEqual({
        endpoint: S3.S3_ENDPOINT,
        bucket: S3.S3_BUCKET,
        accessKeyId: S3.S3_ACCESS_KEY_ID,
        secretAccessKey: S3.S3_SECRET_ACCESS_KEY,
        region: 'us-east-1',
      });
      expect(readEnv({ DATABASE_URL, ...S3, S3_REGION: 'sa-east-1' }).storage?.region).toBe('sa-east-1');
      expect(readEnv({ DATABASE_URL, ...S3, S3_REGION: '' }).storage?.region).toBe('us-east-1');
    });

    it('[api:env-storage] with S3_ENDPOINT, the bucket and the credentials are required (empty counts as missing), and the error carries only the names, alongside the other problems', () => {
      for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
        for (const value of [undefined, '']) {
          const attempt = () => readEnv({ DATABASE_URL, ...S3, [name]: value });

          expect(attempt).toThrow(EnvError);
          expect(attempt).toThrow(new RegExp(name));
          expect(attempt).not.toThrow(new RegExp(S3.S3_SECRET_ACCESS_KEY));
          expect(attempt).not.toThrow(/database-secret/);
        }
      }
      const both = () => readEnv({ DATABASE_URL: 'not-a-url', S3_ENDPOINT: S3.S3_ENDPOINT });
      expect(both).toThrow(/DATABASE_URL/);
      expect(both).toThrow(/S3_BUCKET/);
      expect(() => readEnv({ DATABASE_URL, ...S3, S3_ENDPOINT: 'not-a-url-7731' })).toThrow(/S3_ENDPOINT/);
      expect(() => readEnv({ DATABASE_URL, ...S3, S3_ENDPOINT: 'not-a-url-7731' })).not.toThrow(/7731/);
    });
  });

  describe('[api:oidc-no-config-disabled] Login with Google in the environment', () => {
    const ID = `client-${randomBytes(6).toString('hex')}.apps.example.test`;
    const SECRET = `secret-${randomBytes(12).toString('hex')}`;

    it('[api:oidc-no-config-disabled] without the two variables, or with both empty (the daily-use compose), Google stays off', () => {
      expect(readEnv({ DATABASE_URL }).config.google).toBeNull();
      expect(readEnv({ DATABASE_URL, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }).config.google).toBeNull();
      expect(readEnv({ DATABASE_URL, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_ISSUER: '' }).config.google).toBeNull();
    });

    it('[api:oidc-no-config-disabled] with both, it turns on with Google\'s issuer and the first origin\'s return URL; Secure only with an https origin', () => {
      expect(readEnv({ DATABASE_URL, GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET }).config.google).toEqual({
        clientId: ID,
        clientSecret: SECRET,
        issuer: 'https://accounts.google.com',
        redirectUri: 'http://localhost:5173/api/auth/google/callback',
        secureCookie: false,
      });
      const https = readEnv({
        DATABASE_URL,
        ALLOWED_ORIGINS: 'https://app.example.test/, http://localhost:5173',
        GOOGLE_CLIENT_ID: ID,
        GOOGLE_CLIENT_SECRET: SECRET,
        GOOGLE_ISSUER: 'http://127.0.0.1:4555',
      }).config.google;
      expect(https).toMatchObject({ issuer: 'http://127.0.0.1:4555', redirectUri: 'https://app.example.test/api/auth/google/callback', secureCookie: true });
      expect(readEnv({ DATABASE_URL, GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, GOOGLE_ISSUER: 'http://localhost:4555' }).config.google?.issuer).toBe(
        'http://localhost:4555',
      );
    });

    it.each([
      ['only the id', { GOOGLE_CLIENT_ID: ID }, 'GOOGLE_CLIENT_SECRET'],
      ['only the secret', { GOOGLE_CLIENT_SECRET: SECRET }, 'GOOGLE_CLIENT_ID'],
      ['the id and an empty secret', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: '' }, 'GOOGLE_CLIENT_SECRET'],
      ['the secret and an empty id', { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: SECRET }, 'GOOGLE_CLIENT_ID'],
      ['an http issuer outside loopback', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, GOOGLE_ISSUER: 'http://accounts.example.test' }, 'GOOGLE_ISSUER'],
      ['an issuer that is not a URL', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, GOOGLE_ISSUER: 'accounts' }, 'GOOGLE_ISSUER'],
      ['an issuer of another protocol', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: SECRET, GOOGLE_ISSUER: 'ftp://127.0.0.1' }, 'GOOGLE_ISSUER'],
      ['a secret with a space', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: `${SECRET} x` }, 'GOOGLE_CLIENT_SECRET'],
    ])('[api:oidc-no-config-disabled] %s is an EnvError that names the variable, without the value', (_name, google, variable) => {
      const attempt = () => readEnv({ DATABASE_URL, ...google });

      expect(attempt).toThrow(EnvError);
      expect(attempt).toThrow(variable);
      expect(attempt).not.toThrow(SECRET);
      expect(attempt).not.toThrow(ID);
      expect(attempt).not.toThrow('accounts.example.test');
    });
  });
});
