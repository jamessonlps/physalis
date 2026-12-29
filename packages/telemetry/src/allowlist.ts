import type { Attributes } from '@opentelemetry/api';
import type { LogRecordProcessor, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace';
import { ALLOWED_ATTRIBUTES, URL_ATTRIBUTES } from './attributes.ts';

const MCP_TICKET_SEGMENT = /(\/+mcp\/+(?:uploads|downloads)\/+)[^/?#]+/gi;

const OAUTH_SECRET_PARAM = /([?&](?:code|state|code_verifier|code_challenge|token|access_token|refresh_token)=)[^&#]*/gi;

export function redactMcpTicketPath(path: string): string {
  return path.replace(MCP_TICKET_SEGMENT, '$1{ticket}').replace(OAUTH_SECRET_PARAM, '$1{redacted}');
}

export function sanitizeUrl(url: string): string {
  return redactMcpTicketPath(url.replace(/[?#].*$/s, '').replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1'));
}

function isScalar(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function isExportable(value: unknown): boolean {
  return isScalar(value) || (Array.isArray(value) && value.every(isScalar));
}

export function sanitizeAttributes(attributes: Attributes | undefined): void {
  if (attributes === undefined) return;
  for (const key of Object.keys(attributes)) {
    const value = attributes[key];
    if (!ALLOWED_ATTRIBUTES.has(key) || !isExportable(value)) {
      Reflect.deleteProperty(attributes, key);
    } else if (URL_ATTRIBUTES.has(key)) {
      if (typeof value === 'string') attributes[key] = sanitizeUrl(value);
      else Reflect.deleteProperty(attributes, key);
    }
  }
}

export class AllowlistSpanProcessor implements SpanProcessor {
  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    sanitizeAttributes(span.attributes);
    for (const event of span.events) sanitizeAttributes(event.attributes);
    for (const link of span.links) sanitizeAttributes(link.attributes);
    delete span.status.message;
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class AllowlistLogRecordProcessor implements LogRecordProcessor {
  onEmit(logRecord: ReadWriteLogRecord): void {
    sanitizeAttributes(logRecord.attributes);
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
