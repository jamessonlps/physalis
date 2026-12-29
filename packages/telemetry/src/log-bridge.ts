import { SeverityNumber, logs } from '@opentelemetry/api';
import type { Attributes } from '@opentelemetry/api';
import { z } from 'zod';
import { ATTRIBUTES } from './attributes.ts';

const LOGGER_NAME = '@physalis/telemetry';

const SEVERITIES: ReadonlyMap<string, SeverityNumber> = new Map([
  ['trace', SeverityNumber.TRACE],
  ['debug', SeverityNumber.DEBUG],
  ['info', SeverityNumber.INFO],
  ['warn', SeverityNumber.WARN],
  ['error', SeverityNumber.ERROR],
  ['fatal', SeverityNumber.FATAL],
]);

const ENVELOPE_FIELDS: ReadonlySet<string> = new Set(['trace_id', 'span_id']);

const lineSchema = z.looseObject({
  level: z.string(),
  time: z.string(),
  msg: z.string().optional(),
  err: z.looseObject({ type: z.string().optional() }).optional(),
});

export function emitLogLine(line: string): void {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return;
  }
  const parsed = lineSchema.safeParse(json);
  if (!parsed.success) return;

  const { level, time, msg, err, ...fields } = parsed.data;
  const attributes: Attributes = {};
  for (const [key, value] of Object.entries(fields)) {
    if (ENVELOPE_FIELDS.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      attributes[key] = value;
    }
  }
  if (err?.type !== undefined) attributes[ATTRIBUTES.errorType] = err.type;

  logs.getLogger(LOGGER_NAME).emit({
    timestamp: new Date(time),
    severityNumber: SEVERITIES.get(level) ?? SeverityNumber.UNSPECIFIED,
    severityText: level,
    body: msg,
    attributes,
  });
}
