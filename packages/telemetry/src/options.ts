import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { SpanExporter } from '@opentelemetry/sdk-trace';
import { z } from 'zod';
import { LANGFUSE_DEFAULT_BASE_URL } from './langfuse.ts';

function hasFunctions(value: unknown, names: readonly string[]): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    names.every((name) => name in value && typeof Reflect.get(value, name) === 'function')
  );
}

const spanExporterSchema = z.custom<SpanExporter>((value) => hasFunctions(value, ['export', 'shutdown']), {
  message: 'invalid spans exporter: needs export() and shutdown()',
});

const logExporterSchema = z.custom<LogRecordExporter>(
  (value) => hasFunctions(value, ['export', 'shutdown', 'forceFlush']),
  { message: 'invalid logs exporter: needs export(), shutdown() and forceFlush()' },
);

const metricExporterSchema = z.custom<PushMetricExporter>((value) => hasFunctions(value, ['export', 'forceFlush', 'shutdown']), {
  message: 'invalid metrics exporter: needs export(), forceFlush() and shutdown()',
});

const langfuseSchema = z
  .object({
    baseUrl: z.url({ protocol: /^https?$/ }).default(LANGFUSE_DEFAULT_BASE_URL),
    publicKey: z.string().min(1).optional(),
    secretKey: z.string().min(1).optional(),
  })
  .refine((langfuse) => (langfuse.publicKey === undefined) === (langfuse.secretKey === undefined), {
    message: 'langfuse needs both keys (publicKey and secretKey) or none',
    path: ['secretKey'],
  });

export const telemetryOptionsSchema = z
  .object({
    serviceName: z.string().min(1),
    environment: z.string().min(1),
    otlpEndpoint: z.url({ protocol: /^https?$/ }),
    enabled: z.boolean(),
    spanExporter: spanExporterSchema.optional(),
    logExporter: logExporterSchema.optional(),
    metricExporter: metricExporterSchema.optional(),
    langfuse: langfuseSchema.optional(),
    maxQueueSize: z.number().int().min(1).default(512),
    maxExportBatchSize: z.number().int().min(1).default(128),
    scheduledDelayMillis: z.number().int().min(1).default(1000),
    exportTimeoutMillis: z.number().int().min(1).default(2000),
    shutdownTimeoutMillis: z.number().int().min(1).default(5000),
    metricExportIntervalMillis: z.number().int().min(1).optional(),
  })
  .refine((options) => options.maxExportBatchSize <= options.maxQueueSize, {
    message: 'maxExportBatchSize cannot exceed maxQueueSize',
    path: ['maxExportBatchSize'],
  });

export type TelemetryOptions = z.input<typeof telemetryOptionsSchema>;
export type ResolvedTelemetryOptions = z.output<typeof telemetryOptionsSchema>;
