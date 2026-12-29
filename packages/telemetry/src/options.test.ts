import { describe, expect, it } from 'vitest';
import { telemetryOptionsSchema } from './options.ts';
import { RecordingLogExporter, RecordingSpanExporter } from './recording-exporters.ts';

const valid = {
  serviceName: 'physalis-api',
  environment: 'dev',
  otlpEndpoint: 'http://127.0.0.1:4318',
  enabled: true,
};

describe('telemetryOptionsSchema', () => {
  it('applies short limits by default to the queue and the export', () => {
    expect(telemetryOptionsSchema.parse(valid)).toEqual({
      ...valid,
      maxQueueSize: 512,
      maxExportBatchSize: 128,
      scheduledDelayMillis: 1000,
      exportTimeoutMillis: 2000,
      shutdownTimeoutMillis: 5000,
    });
  });

  it('accepts injected exporters', () => {
    const spanExporter = new RecordingSpanExporter();
    const logExporter = new RecordingLogExporter();
    const parsed = telemetryOptionsSchema.parse({ ...valid, spanExporter, logExporter });
    expect(parsed.spanExporter).toBe(spanExporter);
    expect(parsed.logExporter).toBe(logExporter);
  });

  it.each([
    ['an empty serviceName', { serviceName: '' }, 'serviceName'],
    ['a missing environment', { environment: undefined }, 'environment'],
    ['an endpoint that is not a URL', { otlpEndpoint: 'localhost:4318' }, 'otlpEndpoint'],
    ['an endpoint with another protocol', { otlpEndpoint: 'ftp://127.0.0.1:4318' }, 'otlpEndpoint'],
    ['an enabled that is not a boolean', { enabled: 'sim' }, 'enabled'],
    ['a queue of size zero', { maxQueueSize: 0 }, 'maxQueueSize'],
    ['a batch larger than the queue', { maxQueueSize: 10, maxExportBatchSize: 11 }, 'maxExportBatchSize'],
    ['a span exporter without export()', { spanExporter: { shutdown: () => Promise.resolve() } }, 'spanExporter'],
    ['a span exporter that is not an object', { spanExporter: 'memory' }, 'spanExporter'],
    ['a log exporter without forceFlush()', { logExporter: { export: () => undefined, shutdown: () => Promise.resolve() } }, 'logExporter'],
    ['a null span exporter', { spanExporter: null }, 'spanExporter'],
  ])('rejects %s', (_name, override, field) => {
    const result = telemetryOptionsSchema.safeParse({ ...valid, ...override });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain(field);
  });
});
