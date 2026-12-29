import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { telemetryEnvShape, telemetryOptionsFromEnv } from './env.ts';
import { telemetryOptionsSchema } from './options.ts';

describe('[telemetry:env-schema] telemetry variables shared by the processes', () => {
  it('[telemetry:env-schema] reads the four fields with the default service name given by the process', () => {
    const schema = z.object(telemetryEnvShape('physalis-api'));
    expect(schema.parse({})).toEqual({
      TELEMETRY_ENABLED: false,
      OTEL_DEPLOYMENT_ENVIRONMENT: 'dev',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
      OTEL_SERVICE_NAME: 'physalis-api',
    });
    expect(z.object(telemetryEnvShape('physalis-worker')).parse({}).OTEL_SERVICE_NAME).toBe('physalis-worker');
    expect(
      schema.parse({
        TELEMETRY_ENABLED: 'true',
        OTEL_DEPLOYMENT_ENVIRONMENT: 'prod',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://lgtm:4318',
        OTEL_SERVICE_NAME: 'other-name',
      }),
    ).toEqual({
      TELEMETRY_ENABLED: true,
      OTEL_DEPLOYMENT_ENVIRONMENT: 'prod',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://lgtm:4318',
      OTEL_SERVICE_NAME: 'other-name',
    });
  });

  it.each([
    ['TELEMETRY_ENABLED', 'maybe'],
    ['OTEL_DEPLOYMENT_ENVIRONMENT', ''],
    ['OTEL_EXPORTER_OTLP_ENDPOINT', 'ftp://lgtm:4318'],
    ['OTEL_EXPORTER_OTLP_ENDPOINT', 'lgtm:4318'],
    ['OTEL_SERVICE_NAME', ''],
  ])('[telemetry:env-schema] refuses %s=%j', (name, value) => {
    const result = z.object(telemetryEnvShape('physalis-api')).safeParse({ [name]: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([name]);
  });

  it('[telemetry:env-schema] maps the parsed variables to the options of startTelemetry', () => {
    const env = z.object(telemetryEnvShape('physalis-collab')).parse({ TELEMETRY_ENABLED: '1' });
    const options = telemetryOptionsFromEnv(env);
    expect(options).toEqual({ serviceName: 'physalis-collab', environment: 'dev', otlpEndpoint: 'http://127.0.0.1:4318', enabled: true });
    expect(telemetryOptionsSchema.parse(options)).toMatchObject(options);
  });
});
