import { ExportResultCode } from '@opentelemetry/core';
import type { ExportResult } from '@opentelemetry/core';
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs';
import type { PushMetricExporter, ResourceMetrics } from '@opentelemetry/sdk-metrics';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

type Done = (result: ExportResult) => void;

export class RecordingSpanExporter implements SpanExporter {
  readonly spans: ReadableSpan[] = [];

  export(spans: ReadableSpan[], done: Done): void {
    this.spans.push(...spans);
    done({ code: ExportResultCode.SUCCESS });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class RecordingLogExporter implements LogRecordExporter {
  readonly records: ReadableLogRecord[] = [];

  export(records: ReadableLogRecord[], done: Done): void {
    this.records.push(...records);
    done({ code: ExportResultCode.SUCCESS });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

export class StuckSpanExporter implements SpanExporter {
  readonly delivered: ReadableSpan[] = [];
  private readonly waiting: Done[] = [];
  private open = false;

  export(spans: ReadableSpan[], done: Done): void {
    this.delivered.push(...spans);
    if (this.open) done({ code: ExportResultCode.SUCCESS });
    else this.waiting.push(done);
  }

  release(): void {
    this.open = true;
    for (const done of this.waiting.splice(0)) done({ code: ExportResultCode.SUCCESS });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class StuckLogExporter implements LogRecordExporter {
  readonly delivered: ReadableLogRecord[] = [];
  private readonly waiting: Done[] = [];
  private open = false;

  export(records: ReadableLogRecord[], done: Done): void {
    this.delivered.push(...records);
    if (this.open) done({ code: ExportResultCode.SUCCESS });
    else this.waiting.push(done);
  }

  release(): void {
    this.open = true;
    for (const done of this.waiting.splice(0)) done({ code: ExportResultCode.SUCCESS });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

export interface MetricPoint {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly value?: number;
  readonly count?: number;
  readonly sum?: number | undefined;
}

export class RecordingMetricExporter implements PushMetricExporter {
  readonly exports: ResourceMetrics[] = [];

  export(metrics: ResourceMetrics, done: Done): void {
    this.exports.push(metrics);
    done({ code: ExportResultCode.SUCCESS });
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }

  names(): string[] {
    return metricNames(this.exports.at(-1));
  }

  points(name: string): MetricPoint[] {
    return metricPoints(this.exports.at(-1), name);
  }
}

export function metricNames(exported: ResourceMetrics | undefined): string[] {
  return (exported?.scopeMetrics ?? []).flatMap((scope) => scope.metrics.map((metric) => metric.descriptor.name));
}

export function metricPoints(exported: ResourceMetrics | undefined, name: string): MetricPoint[] {
  const points: MetricPoint[] = [];
  for (const scope of exported?.scopeMetrics ?? []) {
    for (const metric of scope.metrics) {
      if (metric.descriptor.name !== name) continue;
      for (const point of metric.dataPoints) {
        const { value } = point;
        if (typeof value === 'number') points.push({ attributes: point.attributes, value });
        else points.push({ attributes: point.attributes, count: value.count, sum: value.sum });
      }
    }
  }
  return points;
}
