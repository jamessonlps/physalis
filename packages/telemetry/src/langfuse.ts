import { ExportResultCode } from '@opentelemetry/core';
import type { ExportResult } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import { GEN_AI_ATTRIBUTES } from './gen-ai.ts';

export const LANGFUSE_DEFAULT_BASE_URL = 'https://cloud.langfuse.com';

export interface LangfuseConfig {
  readonly baseUrl: string;
  readonly publicKey: string;
  readonly secretKey: string;
}

export function langfuseTracesUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/public/otel/v1/traces`;
}

export function langfuseHeaders(config: LangfuseConfig): Record<string, string> {
  const credentials = Buffer.from(`${config.publicKey}:${config.secretKey}`, 'utf8').toString('base64');
  return { Authorization: `Basic ${credentials}`, 'x-langfuse-ingestion-version': '4' };
}

export class GenAiSpanExporter implements SpanExporter {
  private readonly inner: SpanExporter;

  constructor(inner: SpanExporter) {
    this.inner = inner;
  }

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    const kept = spans.filter((span) => GEN_AI_ATTRIBUTES.operationName in span.attributes);
    if (kept.length === 0) {
      done({ code: ExportResultCode.SUCCESS });
      return;
    }
    this.inner.export(kept, done);
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}

export function createLangfuseExporter(config: LangfuseConfig, timeoutMillis: number): SpanExporter {
  return new GenAiSpanExporter(
    new OTLPTraceExporter({ url: langfuseTracesUrl(config.baseUrl), headers: langfuseHeaders(config), timeoutMillis }),
  );
}
