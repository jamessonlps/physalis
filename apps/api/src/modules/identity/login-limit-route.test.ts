import { ErrorResponse } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { movableClock, ORIGIN, TOKEN, USER, WORKSPACES, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const START = new Date('2026-11-09T12:00:00.000Z');
const EMAIL = 'dev@physalis.local';
const RIGHT_PASSWORD = 'correct-password-fictional';

const login: Core['login'] = (input, now) =>
  Promise.resolve(
    input.email === EMAIL && input.password === RIGHT_PASSWORD
      ? { session: { token: TOKEN, expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) }, me: { user: USER, workspaces: WORKSPACES } }
      : null,
  );

function setup() {
  const clock = movableClock(START);
  const spy = vi.fn<Core['login']>(login);
  const test = createTestApp({ core: { login: spy }, clock });
  const advance = (ms: number) => {
    clock.set(new Date(clock.now().getTime() + ms));
  };
  const attempt = (email: string, password: string) => test.app.request('/auth/login', jsonInit({ email, password }, { Origin: ORIGIN }));
  const wrong = async (email: string, times: number) => {
    const statuses: number[] = [];
    for (let i = 0; i < times; i += 1) statuses.push((await attempt(email, 'wrong-password')).status);
    return statuses;
  };
  return { ...test, spy, advance, attempt, wrong };
}

describe('[api:login-limit] login lockout after five failures from the same email', () => {
  it('[api:login-limit] the fifth failure still returns 401, and the sixth attempt gets 429 rate_limited with Retry-After in seconds, without a cookie', async () => {
    const { wrong, attempt } = setup();

    expect(await wrong(EMAIL, 5)).toEqual([401, 401, 401, 401, 401]);
    const blocked = await attempt(EMAIL, 'wrong-password');

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('300');
    expect(blocked.headers.getSetCookie()).toEqual([]);
    expect(ErrorResponse.parse(await blocked.json()).error).toMatchObject({ code: 'rate_limited', message: 'Too many sign-in attempts. Try again later.' });
  });

  it('[api:login-limit] during the lockout the password is not checked: not even the right one gets through, and the core is not called', async () => {
    const { wrong, attempt, spy } = setup();
    await wrong(EMAIL, 5);
    expect(spy).toHaveBeenCalledTimes(5);

    const rightPassword = await attempt(EMAIL, RIGHT_PASSWORD);
    const wrongPassword = await attempt(EMAIL, 'another-password');

    expect([rightPassword.status, wrongPassword.status]).toEqual([429, 429]);
    expect(rightPassword.headers.getSetCookie()).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(5);
  });

  it('[api:login-limit] the Retry-After follows the clock, and the end of the lockout releases the login and restarts the count', async () => {
    const { wrong, attempt, advance, spy } = setup();
    await wrong(EMAIL, 5);

    advance(120_000);
    const stillBlocked = await attempt(EMAIL, RIGHT_PASSWORD);
    advance(180_000);
    const released = await attempt(EMAIL, RIGHT_PASSWORD);

    expect(stillBlocked.status).toBe(429);
    expect(stillBlocked.headers.get('Retry-After')).toBe('180');
    expect(released.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(6);
  });

  it('[api:login-limit] after the lockout ends the count starts over: another five failures are needed to lock out again', async () => {
    const { wrong, attempt, advance } = setup();
    await wrong(EMAIL, 5);
    advance(300_000);

    expect(await wrong(EMAIL, 5)).toEqual([401, 401, 401, 401, 401]);

    expect((await attempt(EMAIL, RIGHT_PASSWORD)).status).toBe(429);
  });

  it('[api:login-limit] a correct login resets the count: four failures, the success and four more failures do not lock out', async () => {
    const { wrong, attempt } = setup();
    await wrong(EMAIL, 4);

    expect((await attempt(EMAIL, RIGHT_PASSWORD)).status).toBe(200);

    expect(await wrong(EMAIL, 4)).toEqual([401, 401, 401, 401]);
    expect((await attempt(EMAIL, RIGHT_PASSWORD)).status).toBe(200);
  });

  it('[api:login-limit] an unknown email counts the same: it locks out with the same 429 response as an existing email, without revealing which is which', async () => {
    const { wrong, attempt } = setup();
    await wrong('nobody@physalis.local', 5);
    await wrong(EMAIL, 5);

    const unknown = await attempt('nobody@physalis.local', RIGHT_PASSWORD);
    const known = await attempt(EMAIL, RIGHT_PASSWORD);

    expect([unknown.status, known.status]).toEqual([429, 429]);
    expect(unknown.headers.get('Retry-After')).toBe(known.headers.get('Retry-After'));
    const [first, second] = [ErrorResponse.parse(await unknown.json()), ErrorResponse.parse(await known.json())];
    expect({ ...first.error, traceId: '' }).toEqual({ ...second.error, traceId: '' });
  });

  it('[api:login-limit] different emails do not affect each other: locking one out lets the other in', async () => {
    const { wrong, attempt } = setup();
    await wrong('other@physalis.local', 5);

    expect((await attempt('other@physalis.local', 'x')).status).toBe(429);
    expect((await attempt(EMAIL, RIGHT_PASSWORD)).status).toBe(200);
  });

  it('[api:login-limit] the email counts normalized: capital letters and spaces do not escape the lockout', async () => {
    const { attempt } = setup();

    for (const variant of ['DEV@physalis.local', ' dev@Physalis.local', EMAIL, 'Dev@Physalis.Local ', 'dev@physalis.local  ']) {
      expect((await attempt(variant, 'wrong-password')).status).toBe(401);
    }

    expect((await attempt(' DEV@physalis.local', RIGHT_PASSWORD)).status).toBe(429);
  });

  it('[api:login-limit] an invalid request (malformed email, no password) returns 422 and does not count as an attempt', async () => {
    const { wrong, attempt, app } = setup();
    await wrong(EMAIL, 4);

    const malformed = await app.request('/auth/login', jsonInit({ email: 'not-an-email', password: 'x' }, { Origin: ORIGIN }));
    const noPassword = await app.request('/auth/login', jsonInit({ email: EMAIL }, { Origin: ORIGIN }));

    expect([malformed.status, noPassword.status]).toEqual([422, 422]);
    expect((await attempt(EMAIL, RIGHT_PASSWORD)).status).toBe(200);
  });

  it('[api:login-limit] the lockout writes a fixed-text log with the trace_id and without the email or the password, only once', async () => {
    const { wrong, attempt, logs } = setup();
    const blockLogs = () => logs.parsed().filter((line) => JSON.stringify(line).includes('login blocked'));

    await wrong(EMAIL, 4);
    expect(blockLogs()).toEqual([]);
    const fifth = await attempt(EMAIL, 'wrong-password');
    await attempt(EMAIL, 'wrong-password');

    expect(blockLogs()).toHaveLength(1);
    expect(blockLogs()[0]).toMatchObject({ msg: 'login blocked for too many attempts', trace_id: fifth.headers.get('X-Trace-Id') });
    expect(logs.text()).not.toContain('physalis.local');
    expect(logs.text()).not.toContain('wrong-password');
  });
});
