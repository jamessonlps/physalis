import { SeverityNumber } from '@opentelemetry/api';
import { afterEach, describe, expect, it } from 'vitest';
import { emitLogLine } from './log-bridge.ts';
import { RecordingLogExporter, RecordingSpanExporter } from './recording-exporters.ts';
import { startTelemetry } from './start.ts';
import type { TelemetryHandle } from './start.ts';

let handle: TelemetryHandle | undefined;

afterEach(async () => {
  await handle?.shutdown();
  handle = undefined;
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

const TIME = '2026-11-06T21:00:00.000Z';

function line(fields: Record<string, unknown>): string {
  return JSON.stringify({ level: 'info', time: TIME, ...fields });
}

describe('emitLogLine', () => {
  it('converts the pino line into an OTLP record with severity, body and time', async () => {
    const recording = startRecording();

    emitLogLine(line({ level: 'warn', msg: 'slow task', workspace_id: 'ws-1' }));

    const [record] = await recording.exported();
    expect(record?.severityText).toBe('warn');
    expect(record?.severityNumber).toBe(SeverityNumber.WARN);
    expect(record?.body).toBe('slow task');
    expect(record?.hrTime).toEqual([Math.floor(Date.parse(TIME) / 1000), 0]);
    expect(record?.attributes).toEqual({ workspace_id: 'ws-1' });
  });

  it.each([
    ['trace', SeverityNumber.TRACE],
    ['debug', SeverityNumber.DEBUG],
    ['info', SeverityNumber.INFO],
    ['warn', SeverityNumber.WARN],
    ['error', SeverityNumber.ERROR],
    ['fatal', SeverityNumber.FATAL],
  ])('maps the level %s to the OTLP severity', async (level, severity) => {
    const recording = startRecording();

    emitLogLine(line({ level, msg: 'x' }));

    expect((await recording.exported())[0]?.severityNumber).toBe(severity);
  });

  it('uses unspecified severity for an unknown level', async () => {
    const recording = startRecording();

    emitLogLine(line({ level: 'audit', msg: 'x' }));

    const [record] = await recording.exported();
    expect(record?.severityNumber).toBe(SeverityNumber.UNSPECIFIED);
    expect(record?.severityText).toBe('audit');
  });

  it('only forwards scalar fields as attributes and does not duplicate trace_id and span_id', async () => {
    const recording = startRecording();

    emitLogLine(
      line({
        msg: 'x',
        workspace_id: 'ws-1',
        'server.port': 8080,
        'http.route': true,
        feature: ['tasks'],
        session_id: { id: 's' },
        trace_id: 'a'.repeat(32),
        span_id: 'b'.repeat(16),
      }),
    );

    const [record] = await recording.exported();
    expect(record?.attributes).toEqual({ workspace_id: 'ws-1', 'server.port': 8080, 'http.route': true });
  });

  it('carries only the error type, never the message or the stack', async () => {
    const recording = startRecording();

    emitLogLine(line({ level: 'error', msg: 'failed', err: { type: 'ConflictError', message: 'secret-1', stack: 'secret-2' } }));

    const [record] = await recording.exported();
    expect(record?.attributes).toEqual({ 'error.type': 'ConflictError' });
  });

  it('accepts a line without a message and an error without a type', async () => {
    const recording = startRecording();

    emitLogLine(line({ err: { message: 'x' } }));

    const [record] = await recording.exported();
    expect(record?.body).toBeUndefined();
    expect(record?.attributes).toEqual({});
  });

  it('ignores, without throwing, anything that is not a pino log line', async () => {
    const recording = startRecording();

    expect(() => {
      emitLogLine('this is not JSON');
      emitLogLine('[1,2,3]');
      emitLogLine(JSON.stringify({ msg: 'neither level nor time' }));
    }).not.toThrow();

    expect(await recording.exported()).toEqual([]);
  });

  it('does nothing when telemetry is off', () => {
    expect(() => {
      emitLogLine(line({ msg: 'x' }));
    }).not.toThrow();
  });
});
