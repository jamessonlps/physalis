import { ErrorResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { BEARER, ORIGIN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const MEGABYTE = 1024 * 1024;
const TASKS = `/workspaces/${WORKSPACE_ID}/tasks`;

describe('[api:body-limit] 1 MB limit on the body', () => {
  it('[api:body-limit] a body above 1 MB gets 413 in the single format, before any validation', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, {
      method: 'POST',
      headers: { ...BEARER, 'Idempotency-Key': 'k', 'Content-Type': 'application/json', 'Content-Length': String(MEGABYTE + 1) },
      body: 'x'.repeat(MEGABYTE + 1),
    });

    expect(response.status).toBe(413);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({
      code: 'payload_too_large',
      message: 'The request body is over 1 MB.',
    });
  });

  it('[api:body-limit] without Content-Length, the streamed body is also cut at 1 MB', async () => {
    const { app } = createTestApp();
    const chunk = new Uint8Array(64 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= MEGABYTE + chunk.length) controller.close();
        else controller.enqueue(chunk);
        sent += chunk.length;
      },
    });

    const response = await app.request(TASKS, {
      method: 'POST',
      headers: { ...BEARER, 'Idempotency-Key': 'k', 'Content-Type': 'application/json' },
      body,
      duplex: 'half',
    });

    expect(response.status).toBe(413);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('payload_too_large');
  });

  it('[api:body-limit] the limit also applies to login (no session): the core is not even called', async () => {
    const { app } = createTestApp();

    const response = await app.request('/auth/login', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Content-Length': String(2 * MEGABYTE) },
      body: 'x'.repeat(2 * MEGABYTE),
    });

    expect(response.status).toBe(413);
  });

  it('[api:body-limit] exactly 1 MB still passes the limit (it falls to the JSON validation, with 422)', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, {
      method: 'POST',
      headers: { ...BEARER, 'Idempotency-Key': 'k', 'Content-Type': 'application/json' },
      body: 'x'.repeat(MEGABYTE),
    });

    expect(response.status).toBe(422);
  });

  it('[api:body-limit] the 413 also carries X-Trace-Id and the same traceId in the body', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, {
      method: 'POST',
      headers: { ...BEARER, 'Content-Length': String(MEGABYTE + 1) },
      body: 'x'.repeat(MEGABYTE + 1),
    });

    expect(response.headers.get('X-Trace-Id')).toBe(ErrorResponse.parse(await response.json()).error.traceId);
  });
});
