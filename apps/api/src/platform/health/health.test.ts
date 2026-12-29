import { ErrorResponse, HealthReadyResponse, HealthResponse } from '@physalis/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PingResult } from '@physalis/core';
import { createTestApp } from '../../../test-kit/fake-core.ts';
import { HEALTH_READY_TIMEOUT_MS } from './routes.ts';

afterEach(() => {
  vi.useRealTimers();
});

const TRACE_ID = /^[0-9a-f]{32}$/;

describe('API health', () => {
  it('[api:health-live] GET /health/live answers 200 with the contract\'s body, without touching the core', async () => {
    const { app } = createTestApp();

    const response = await app.request('/health/live');

    expect(response.status).toBe(200);
    expect(HealthResponse.parse(await response.json())).toEqual({ status: 'ok' });
    expect(response.headers.get('X-Trace-Id')).toMatch(TRACE_ID);
  });

  it('[api:health-live] the usual GET /health has not changed', async () => {
    const { app } = createTestApp();

    const response = await app.request('/health');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('[api:health-ready] with the ping at ok, GET /health/ready answers 200 with the contract\'s body and passes the deadline to the core', async () => {
    const ping = vi.fn<(timeoutMs: number) => Promise<PingResult>>(() => Promise.resolve('ok'));
    const { app } = createTestApp({ core: { ping } });

    const response = await app.request('/health/ready');

    expect(response.status).toBe(200);
    expect(HealthReadyResponse.parse(await response.json())).toEqual({ status: 'ok', database: 'ok' });
    expect(ping).toHaveBeenCalledExactlyOnceWith(HEALTH_READY_TIMEOUT_MS);
    expect(HEALTH_READY_TIMEOUT_MS).toBe(2000);
  });

  it('[api:health-ready-no-database] with the ping at unavailable, it answers 503 in the error format, with the unavailable code and the traceId', async () => {
    const { app } = createTestApp({ core: { ping: () => Promise.resolve('unavailable') } });

    const response = await app.request('/health/ready');

    expect(response.status).toBe(503);
    const { error } = ErrorResponse.parse(await response.json());
    expect(error).toMatchObject({ code: 'unavailable', message: 'The database did not respond.' });
    expect(error.traceId).toBe(response.headers.get('X-Trace-Id'));
  });

  it('[api:health-ready-no-database] with a ping that never answers, the 2 s deadline gives 503 unavailable', async () => {
    vi.useFakeTimers();
    const { app } = createTestApp({ core: { ping: () => new Promise<PingResult>(() => undefined) } });

    const pending = app.request('/health/ready');
    await vi.advanceTimersByTimeAsync(HEALTH_READY_TIMEOUT_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('unavailable');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[api:health-ready-no-database] with a ping that fails, it answers 503 unavailable, without the error\'s message and with no pending timer', async () => {
    vi.useFakeTimers();
    const { app, logs } = createTestApp({ core: { ping: () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:5432 secret')) } });

    const response = await app.request('/health/ready');

    expect(response.status).toBe(503);
    const text = await response.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error.code).toBe('unavailable');
    expect(text).not.toContain('ECONNREFUSED');
    expect(logs.text()).not.toContain('ECONNREFUSED');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('[api:health-ready] both probes are public: they answer without a session and with an Origin from another site', async () => {
    const { app } = createTestApp({ core: { ping: () => Promise.resolve('ok') } });

    const live = await app.request('/health/live', { headers: { Origin: 'http://other.example' } });
    const ready = await app.request('/health/ready', { headers: { Origin: 'http://other.example' } });

    expect([live.status, ready.status]).toEqual([200, 200]);
  });
});
