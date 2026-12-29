import { randomUUID } from 'node:crypto';
import { context, logs, metrics, propagation, trace } from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { AggregationTemporality, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { AllowlistLogRecordProcessor, AllowlistSpanProcessor } from './allowlist.ts';
import { createLangfuseExporter } from './langfuse.ts';
import { METRIC_NAMES } from './metric-names.ts';
import { metricViews } from './metric-views.ts';
import { meter } from './metrics.ts';
import { telemetryOptionsSchema } from './options.ts';
import type { ResolvedTelemetryOptions, TelemetryOptions } from './options.ts';

export interface TelemetryHandle {
  shutdown(): Promise<void>;
  flushMetrics(): Promise<void>;
}

export const DEFAULT_METRIC_EXPORT_INTERVAL_MILLIS = 30_000;

export function metricIntervalFromEnv(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_METRIC_EXPORT_INTERVAL_MILLIS;
}

export function createInstrumentations() {
  return [
    new HttpInstrumentation(),
    new UndiciInstrumentation(),
    new PgInstrumentation({ ignoreConnectSpans: true }),
    new RuntimeNodeInstrumentation(),
  ];
}

function withinTimeout(work: Promise<unknown>, timeoutMillis: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMillis);
    const settle = (): void => {
      clearTimeout(timer);
      resolve();
    };
    work.then(settle, settle);
  });
}

function otlpUrl(endpoint: string, signalPath: string): string {
  return `${endpoint.replace(/\/+$/, '')}${signalPath}`;
}

function buildExporters(options: ResolvedTelemetryOptions) {
  const { otlpEndpoint, exportTimeoutMillis } = options;
  const spanExporter =
    options.spanExporter ??
    new OTLPTraceExporter({
      url: otlpUrl(otlpEndpoint, '/v1/traces'),
      timeoutMillis: exportTimeoutMillis,
    });
  const logExporter =
    options.logExporter ??
    new OTLPLogExporter({
      url: otlpUrl(otlpEndpoint, '/v1/logs'),
      timeoutMillis: exportTimeoutMillis,
    });
  const metricExporter =
    options.metricExporter ??
    new OTLPMetricExporter({
      url: otlpUrl(otlpEndpoint, '/v1/metrics'),
      timeoutMillis: exportTimeoutMillis,
      temporalityPreference: AggregationTemporality.CUMULATIVE,
    });
  return { spanExporter, logExporter, metricExporter };
}

export function startTelemetry(input: TelemetryOptions): TelemetryHandle {
  const options = telemetryOptionsSchema.parse(input);
  if (!options.enabled) return { shutdown: () => Promise.resolve(), flushMetrics: () => Promise.resolve() };

  const { spanExporter, logExporter, metricExporter } = buildExporters(options);
  const metricInterval = options.metricExportIntervalMillis ?? metricIntervalFromEnv(process.env['OTEL_METRIC_EXPORT_INTERVAL']);
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: metricInterval,
    exportTimeoutMillis: Math.min(options.exportTimeoutMillis, metricInterval),
  });
  const batch = {
    maxQueueSize: options.maxQueueSize,
    maxExportBatchSize: options.maxExportBatchSize,
    scheduledDelayMillis: options.scheduledDelayMillis,
    exportTimeoutMillis: options.exportTimeoutMillis,
  };
  const { langfuse } = options;
  const langfuseExporter =
    langfuse?.publicKey !== undefined && langfuse.secretKey !== undefined
      ? createLangfuseExporter(
          { baseUrl: langfuse.baseUrl, publicKey: langfuse.publicKey, secretKey: langfuse.secretKey },
          options.exportTimeoutMillis,
        )
      : undefined;
  const instrumentations = createInstrumentations();
  const sdk = new NodeSDK({
    autoDetectResources: false,
    resource: resourceFromAttributes({
      'service.name': options.serviceName,
      'deployment.environment.name': options.environment,
      'service.instance.id': randomUUID(),
    }),
    metricReaders: [metricReader],
    views: metricViews(),
    instrumentations,
    spanProcessors: [
      new AllowlistSpanProcessor(),
      new BatchSpanProcessor({ exporter: spanExporter, ...batch }),
      ...(langfuseExporter === undefined ? [] : [new BatchSpanProcessor({ exporter: langfuseExporter, ...batch })]),
    ],
    logRecordProcessors: [
      new AllowlistLogRecordProcessor(),
      new BatchLogRecordProcessor({ exporter: logExporter, ...batch }),
    ],
  });
  sdk.start();
  meter().observe(METRIC_NAMES.processMemoryUsage, () => [{ value: process.memoryUsage().rss }]);

  let stopped: Promise<void> | undefined;
  return {
    flushMetrics: () => withinTimeout(metricReader.forceFlush(), options.shutdownTimeoutMillis),
    shutdown() {
      stopped ??= withinTimeout(sdk.shutdown(), options.shutdownTimeoutMillis).then(() => {
        for (const instrumentation of instrumentations) instrumentation.disable();
        trace.disable();
        logs.disable();
        metrics.disable();
        context.disable();
        propagation.disable();
      });
      return stopped;
    },
  };
}
