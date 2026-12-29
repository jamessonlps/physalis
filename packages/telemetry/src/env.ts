import { z } from 'zod';
import type { TelemetryOptions } from './options.ts';

export interface TelemetryEnvValues {
  readonly TELEMETRY_ENABLED: boolean;
  readonly OTEL_DEPLOYMENT_ENVIRONMENT: string;
  readonly OTEL_EXPORTER_OTLP_ENDPOINT: string;
  readonly OTEL_SERVICE_NAME: string;
}

export type TelemetryEnvOptions = Pick<TelemetryOptions, 'serviceName' | 'environment' | 'otlpEndpoint' | 'enabled'>;

export function telemetryEnvShape(defaultServiceName: string) {
  return {
    TELEMETRY_ENABLED: z.stringbool().default(false),
    OTEL_DEPLOYMENT_ENVIRONMENT: z.string().min(1).default('dev'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:4318'),
    OTEL_SERVICE_NAME: z.string().min(1).default(defaultServiceName),
  };
}

export function telemetryOptionsFromEnv(env: TelemetryEnvValues): TelemetryEnvOptions {
  return {
    serviceName: env.OTEL_SERVICE_NAME,
    environment: env.OTEL_DEPLOYMENT_ENVIRONMENT,
    otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    enabled: env.TELEMETRY_ENABLED,
  };
}
