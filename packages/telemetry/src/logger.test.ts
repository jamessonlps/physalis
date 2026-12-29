import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger, REDACTED_KEYS } from './logger.ts';
import { RecordingLogExporter, RecordingSpanExporter } from './recording-exporters.ts';
import { SPAN_NAMES } from './span-names.ts';
import { startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';
import { withSpan } from './with-span.ts';

const SECRET = 'secret-5e4d3c2b';
const CONTENT = "Meeting about Maria's dismissal";
const lineSchema = z.record(z.string(), z.unknown());
const base = { workspace_id: 'ws-1', session_id: 'none', feature: 'tasks' };

let handle: TelemetryHandle | undefined;

afterEach(async () => {
  await handle?.shutdown();
  handle = undefined;
  vi.restoreAllMocks();
});

function startRecording() {
  const logs = new RecordingLogExporter();
  handle = startTelemetry({
    serviceName: 'test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter: new RecordingSpanExporter(),
    logExporter: logs,
    scheduledDelayMillis: 60_000,
  });
  return {
    async exported() {
      await handle?.shutdown();
      return logs.records;
    },
  };
}

function captured() {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(text: string) {
        lines.push(text);
      },
    },
    json(): Record<string, unknown>[] {
      return lines.map((text) => lineSchema.parse(JSON.parse(text)));
    },
  };
}

describe('createLogger', () => {
  it('[telemetry:log-with-trace] the line inside a span carries its trace_id and span_id, and the OTLP record carries the same context', async () => {
    const recording = startRecording();
    const out = captured();
    const logger = createLogger({ destination: out.destination });
    let ids: { traceId: string; spanId: string } | undefined;

    await withSpan(SPAN_NAMES.taskCreate, base, (span) => {
      ids = span.spanContext();
      logger.info({ workspace_id: 'ws-1' }, 'task created');
    });

    expect(ids).toBeDefined();
    expect(out.json()).toHaveLength(1);
    expect(out.json()[0]).toMatchObject({ trace_id: ids?.traceId, span_id: ids?.spanId, msg: 'task created' });
    expect(ids?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(ids?.spanId).toMatch(/^[0-9a-f]{16}$/);
    const [record] = await recording.exported();
    expect(record?.spanContext?.traceId).toBe(ids?.traceId);
    expect(record?.spanContext?.spanId).toBe(ids?.spanId);
  });

  it('[telemetry:log-with-trace] each line of a nested span carries the span it was written in', async () => {
    startRecording();
    const out = captured();
    const logger = createLogger({ destination: out.destination });
    const seen: string[] = [];

    await withSpan(SPAN_NAMES.taskCreate, base, (outer) => {
      seen.push(outer.spanContext().spanId);
      logger.info('outside');
      return withSpan(SPAN_NAMES.taskRead, base, (inner) => {
        seen.push(inner.spanContext().spanId);
        logger.info('inside');
      });
    });

    expect(out.json().map((entry) => entry['span_id'])).toEqual(seen);
    expect(new Set(out.json().map((entry) => entry['trace_id'])).size).toBe(1);
  });

  it('a line outside any span carries neither trace_id nor span_id', () => {
    startRecording();
    const out = captured();

    createLogger({ destination: out.destination }).info('no span');

    expect(out.json()[0]).not.toHaveProperty('trace_id');
    expect(out.json()[0]).not.toHaveProperty('span_id');
  });

  it('writes JSON with the level by name, an ISO time and no pid or hostname', () => {
    const out = captured();

    createLogger({ destination: out.destination }).warn({ workspace_id: 'ws-1' }, 'slow');

    const [{ time, ...entry } = {}] = out.json();
    expect(String(time)).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    expect(entry).toEqual({ level: 'warn', workspace_id: 'ws-1', msg: 'slow' });
    expect(out.lines[0]?.endsWith('\n')).toBe(true);
  });

  it('respects the minimum level and uses info by default', () => {
    const out = captured();
    const standard = createLogger({ destination: out.destination });
    const verbose = createLogger({ destination: out.destination, level: 'debug' });

    standard.debug('discarded');
    verbose.debug('kept');

    expect(out.json().map((entry) => entry['msg'])).toEqual(['kept']);
  });

  it('writes to standard output when given no destination', () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    createLogger().info('to the terminal');

    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0]?.[0])).toContain('"msg":"to the terminal"');
  });

  it('[telemetry:no-secrets] replaces password, token, authorization, cookie and set-cookie with [REDACTED], at the top level and nested', () => {
    const out = captured();
    const logger = createLogger({ destination: out.destination });
    const secrets = Object.fromEntries(REDACTED_KEYS.map((key) => [key, SECRET]));

    logger.info({ ...secrets, user: { ...secrets }, req: { headers: { ...secrets }, url: '/tasks' }, workspace_id: 'ws-1' }, 'login');

    expect(out.lines[0]).not.toContain(SECRET);
    const [entry] = out.json();
    for (const key of REDACTED_KEYS) {
      expect(entry?.[key]).toBe('[REDACTED]');
      expect(entry?.['user']).toMatchObject({ [key]: '[REDACTED]' });
      expect(entry?.['req']).toMatchObject({ headers: { [key]: '[REDACTED]' }, url: '/tasks' });
    }
    expect(entry?.['workspace_id']).toBe('ws-1');
  });

  it('[telemetry:no-secrets] the OTLP record carries no field outside the list, and the error only its type', async () => {
    const recording = startRecording();
    const out = captured();
    const logger = createLogger({ destination: out.destination });

    logger.error({ workspace_id: 'ws-1', title: CONTENT, password: SECRET, err: new RangeError(`failed ${SECRET}`) }, 'failed');

    const [record] = await recording.exported();
    expect(record?.attributes).toEqual({ workspace_id: 'ws-1', 'error.type': 'RangeError' });
    expect(JSON.stringify(record?.attributes)).not.toContain(SECRET);
    expect(JSON.stringify(record?.attributes)).not.toContain(CONTENT);
    expect(record?.severityText).toBe('error');
  });
});
