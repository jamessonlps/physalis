import { describe, expect, it } from 'vitest';
import { EnvError, readCollabEnv } from './env.ts';

const SECRET_URL = 'postgres://physalis:secret-password@127.0.0.1:5432/physalis';

describe('[collab:config] the collaboration server environment', () => {
  it('[collab:config] with only DATABASE_URL it uses the defaults: port 3002 on 127.0.0.1, a 2 s debounce, 10 min of idleness and no origin', () => {
    expect(readCollabEnv({ DATABASE_URL: SECRET_URL })).toEqual({
      databaseUrl: SECRET_URL,
      allowedOrigins: [],
      port: 3002,
      host: '127.0.0.1',
      debounceMs: 2000,
      idleUnloadSeconds: 600,
      stopTimeoutSeconds: 20,
      telemetry: { serviceName: 'physalis-collab', environment: 'dev', otlpEndpoint: 'http://127.0.0.1:4318', enabled: false },
    });
  });

  it('[collab:config] reads the variables given, with the comma-separated origin list normalized', () => {
    const env = readCollabEnv({
      DATABASE_URL: SECRET_URL,
      ALLOWED_ORIGINS: ' https://physalis.local , http://localhost:5173/ ,',
      COLLAB_PORT: '4002',
      COLLAB_HOST: '0.0.0.0',
      COLLAB_DEBOUNCE_MS: '50',
      COLLAB_IDLE_UNLOAD_SECONDS: '30',
      COLLAB_STOP_TIMEOUT_SECONDS: '5',
      TELEMETRY_ENABLED: 'true',
      OTEL_DEPLOYMENT_ENVIRONMENT: 'production',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://lgtm:4318',
      OTEL_SERVICE_NAME: 'other-name',
    });
    expect(env).toEqual({
      databaseUrl: SECRET_URL,
      allowedOrigins: ['https://physalis.local', 'http://localhost:5173'],
      port: 4002,
      host: '0.0.0.0',
      debounceMs: 50,
      idleUnloadSeconds: 30,
      stopTimeoutSeconds: 5,
      telemetry: { serviceName: 'other-name', environment: 'production', otlpEndpoint: 'http://lgtm:4318', enabled: true },
    });
  });

  it('[collab:config] an invalid environment throws EnvError with the variable names, never the values', () => {
    const attempt = () =>
      readCollabEnv({
        DATABASE_URL: 'mysql://user:secret-password@host/db',
        ALLOWED_ORIGINS: 'ftp://secret-password.example',
        COLLAB_PORT: '70000',
        COLLAB_DEBOUNCE_MS: 'fast',
        COLLAB_IDLE_UNLOAD_SECONDS: '0',
      });
    expect(attempt).toThrow(EnvError);
    let message = '';
    try {
      attempt();
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toMatch(/^Invalid environment: .+\.$/);
    for (const name of ['DATABASE_URL', 'ALLOWED_ORIGINS', 'COLLAB_PORT', 'COLLAB_DEBOUNCE_MS', 'COLLAB_IDLE_UNLOAD_SECONDS']) expect(message).toContain(name);
    expect(message).not.toContain('secret-password');
    expect(() => readCollabEnv({})).toThrow(/DATABASE_URL/);
  });
});
