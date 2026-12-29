import { isSpanContextValid, trace } from '@opentelemetry/api';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { emitLogLine } from './log-bridge.ts';

export const REDACTED_KEYS = ['password', 'token', 'authorization', 'cookie', 'set-cookie'] as const;

const REDACT_PATHS = REDACTED_KEYS.flatMap((key) => [`["${key}"]`, `*["${key}"]`, `*.*["${key}"]`]);

export interface LogDestination {
  write(line: string): unknown;
}

export interface LoggerOptions {
  readonly level?: string;
  readonly destination?: LogDestination;
}

function traceFields(): { trace_id?: string; span_id?: string } {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext === undefined || !isSpanContextValid(spanContext)) return {};
  return { trace_id: spanContext.traceId, span_id: spanContext.spanId };
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const destination = options.destination ?? process.stdout;
  return pino(
    {
      level: options.level ?? 'info',
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      mixin: traceFields,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    },
    {
      write(line: string) {
        destination.write(line);
        emitLogLine(line);
      },
    },
  );
}
