import { BackupOverview, ErrorResponse, FileResponse, MeResponse } from '@physalis/contracts';
import { PersistenceError, StorageFailure, type ApiCore, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { readEnv } from '../env.ts';
import { createOpenApiDocument } from '../openapi/document.ts';
import { BEARER, ORIGIN, TASK, TOKEN, USER, WORKSPACES, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;
const CREDENTIALS = { email: 'dev@physalis.local', password: 'fake-password' };
const DATABASE_URL = 'postgres://physalis:password@127.0.0.1:5432/physalis';
const ANY_ID = '019a0000-0000-7000-8000-00000000abcd';

const login: Core['login'] = (_input, now) =>
  Promise.resolve({ session: { token: TOKEN, expiresAt: new Date(now.getTime() + THIRTY_DAYS_S * 1000) }, me: { user: USER, workspaces: WORKSPACES } });

const Paths = z.record(z.string(), z.record(z.string(), z.unknown()));
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface DocumentedRoute {
  readonly method: string;
  readonly path: string;
  readonly url: string;
}

function documentedRoutes(): DocumentedRoute[] {
  const paths = Paths.parse(createOpenApiDocument().paths);
  return Object.entries(paths).flatMap(([path, operations]) =>
    HTTP_METHODS.filter((method) => method in operations).map((method) => ({
      method: method.toUpperCase(),
      path,
      url: path.replace(/\{(\w+)\}/g, (_match, name: string) => (name === 'workspaceId' ? WORKSPACE_ID : ANY_ID)),
    })),
  );
}

const ROUTES = documentedRoutes();
const WRITES = ROUTES.filter((route) => route.method !== 'GET');
const routeName = (route: DocumentedRoute) => `${route.method} ${route.path}`;

function cookieAttributes(header: string | undefined): string[] {
  return (header ?? '').split('; ').slice(1);
}

describe('[api:session-cookie] the session cookie', () => {
  it.each([
    { secureCookies: false, secure: false },
    { secureCookies: true, secure: true },
  ])('[api:session-cookie] at login: HttpOnly, SameSite=Lax, Path=/ and 30 days; Secure only with COOKIE_SECURE (secureCookies $secureCookies)', async ({ secureCookies, secure }) => {
    const { app } = createTestApp({ core: { login }, config: { secureCookies } });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    expect(response.status).toBe(200);
    const [cookie, ...others] = response.headers.getSetCookie();
    expect(others).toEqual([]);
    expect(cookie?.split('; ')[0]).toBe(`physalis_session=${TOKEN}`);
    const attributes = cookieAttributes(cookie);
    expect(attributes).toEqual(expect.arrayContaining(['HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${String(THIRTY_DAYS_S)}`]));
    expect(attributes.includes('Secure')).toBe(secure);
    expect(attributes.some((attribute) => attribute.startsWith('Domain='))).toBe(false);
    expect(await response.text()).not.toContain(TOKEN);
  });

  it.each([
    { secureCookies: false, secure: false },
    { secureCookies: true, secure: true },
  ])('[api:session-cookie] at logout the cookie is deleted on the same Path, and Secure follows COOKIE_SECURE (secureCookies $secureCookies)', async ({ secureCookies, secure }) => {
    const { app } = createTestApp({ core: { logout: () => Promise.resolve() }, config: { secureCookies } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN } });

    expect(response.status).toBe(204);
    const [cookie] = response.headers.getSetCookie();
    expect(cookie?.split('; ')[0]).toBe('physalis_session=');
    const attributes = cookieAttributes(cookie);
    expect(attributes).toEqual(expect.arrayContaining(['Path=/', 'Max-Age=0']));
    expect(attributes.includes('Secure')).toBe(secure);
  });

  it.each([
    { value: undefined, secureCookies: false },
    { value: 'false', secureCookies: false },
    { value: 'true', secureCookies: true },
    { value: '1', secureCookies: true },
  ])('[api:session-cookie] COOKIE_SECURE=$value in the environment becomes secureCookies $secureCookies', ({ value, secureCookies }) => {
    const env = readEnv({ DATABASE_URL, ...(value === undefined ? {} : { COOKIE_SECURE: value }) });

    expect(env.config.secureCookies).toBe(secureCookies);
  });

  it('[api:session-cookie] the session cookie opens the reads, and a cookie with another name does not', async () => {
    const { app } = createTestApp();

    const withSession = await app.request('/me', { headers: { Cookie: `physalis_session=${TOKEN}` } });
    const otherName = await app.request('/me', { headers: { Cookie: `session=${TOKEN}` } });

    expect(withSession.status).toBe(200);
    expect(MeResponse.parse(await withSession.json()).user).toEqual(USER);
    expect(otherName.status).toBe(401);
  });
});

describe('[api:origin-on-write] writes only from the allowed origin, route by route', () => {
  it('[api:origin-on-write] the document has write routes for every state-changing method', () => {
    expect(new Set(WRITES.map((route) => route.method))).toEqual(new Set(['POST', 'PUT', 'PATCH', 'DELETE']));
  });

  it.each(WRITES.map((route) => [routeName(route), route] as const))(
    '[api:origin-on-write] %s: an Origin from outside the list gets 403 before the core, with a cookie or with Bearer',
    async (_name, route) => {
      const core = vi.fn<Core['authenticate']>(() => Promise.resolve(USER));
      const { app } = createTestApp({ core: { authenticate: core } });
      const send = (headers: Record<string, string>) =>
        app.request(route.url, { method: route.method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'origin-1', ...headers }, body: '{}' });

      const responses = [
        await send({ Origin: 'http://evil.example', Cookie: `physalis_session=${TOKEN}` }),
        await send({ Origin: 'http://evil.example', ...BEARER }),
        await send({ Origin: 'null', Cookie: `physalis_session=${TOKEN}` }),
      ];

      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'forbidden', message: 'Origin not allowed.' });
      }
      expect(core).not.toHaveBeenCalled();
    },
  );

  it.each(WRITES.map((route) => [routeName(route), route] as const))(
    '[api:origin-on-write] %s: no Origin and no Bearer (only the cookie, or nothing) also gets 403',
    async (_name, route) => {
      const core = vi.fn<Core['authenticate']>(() => Promise.resolve(USER));
      const { app } = createTestApp({ core: { authenticate: core } });
      const send = (headers: Record<string, string>) =>
        app.request(route.url, { method: route.method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'origin-2', ...headers }, body: '{}' });

      for (const response of [await send({ Cookie: `physalis_session=${TOKEN}` }), await send({})]) {
        expect(response.status).toBe(403);
        expect(ErrorResponse.parse(await response.json()).error.code).toBe('forbidden');
      }
      expect(core).not.toHaveBeenCalled();
    },
  );

  it.each(WRITES.map((route) => [routeName(route), route] as const))(
    '[api:origin-on-write] %s: the interface\'s origin with the cookie passes the check (the response is not the origin refusal)',
    async (_name, route) => {
      const { app } = createTestApp();

      const response = await app.request(route.url, {
        method: route.method,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'origin-3', Origin: ORIGIN, Cookie: `physalis_session=${TOKEN}` },
        body: '{}',
      });

      const body = await response.text();
      expect(body).not.toContain('Origin not allowed.');
    },
  );
});

function driverError(): Error {
  const error = new Error('duplicate key value violates unique constraint "items_ref_unique" -- insert into items (title) values ($1)');
  return Object.assign(error, {
    code: '23505',
    detail: 'Key (title)=(Title confidential) already exists.',
    where: 'SQL statement "insert into items"',
    query: 'insert into items (title) values ($1)',
    connectionString: DATABASE_URL,
  });
}

function failingCore(error: () => Error): Partial<ApiCore> {
  const fail = () => Promise.reject(error());
  return {
    login: fail,
    logout: fail,
    listWorkspaces: fail,
    getTask: fail,
    createTask: fail,
    updateTask: fail,
    createTaskAndRead: fail,
    updateTaskAndRead: fail,
    searchTasks: fail,
    getHierarchy: fail,
    createSpace: fail,
    createConnection: fail,
    getBackupOverview: fail,
  };
}

const INTERNAL_PROBES: readonly { readonly name: string; readonly url: string; readonly init: RequestInit }[] = [
  { name: 'POST /auth/login', url: '/auth/login', init: jsonInit(CREDENTIALS, { Origin: ORIGIN }) },
  { name: 'POST /auth/logout', url: '/auth/logout', init: { method: 'POST', headers: BEARER } },
  { name: 'GET /me', url: '/me', init: { headers: BEARER } },
  { name: 'GET task', url: `/workspaces/${WORKSPACE_ID}/tasks/TASK-1`, init: { headers: BEARER } },
  { name: 'POST task', url: `/workspaces/${WORKSPACE_ID}/tasks`, init: jsonInit({ listId: TASK.listId, title: 'Any' }, { ...BEARER, 'Idempotency-Key': 'k-1' }) },
  {
    name: 'PATCH task',
    url: `/workspaces/${WORKSPACE_ID}/tasks/${TASK.id}`,
    init: { ...jsonInit({ expectedRevision: 1, changes: { title: 'Another' } }, { ...BEARER, 'Idempotency-Key': 'k-2' }), method: 'PATCH' },
  },
  { name: 'GET search', url: `/workspaces/${WORKSPACE_ID}/search/tasks?q=any`, init: { headers: BEARER } },
  { name: 'GET hierarchy', url: `/workspaces/${WORKSPACE_ID}/hierarchy`, init: { headers: BEARER } },
  { name: 'POST space', url: `/workspaces/${WORKSPACE_ID}/spaces`, init: jsonInit({ name: 'Space' }, { ...BEARER, 'Idempotency-Key': 'k-3' }) },
  { name: 'POST connection', url: `/workspaces/${WORKSPACE_ID}/connections`, init: jsonInit({ name: 'Connection', scopes: [], places: [{ kind: 'workspace' }] }, { ...BEARER, 'Idempotency-Key': 'k-4' }) },
  { name: 'GET backup', url: `/workspaces/${WORKSPACE_ID}/backup`, init: { headers: BEARER } },
];

const LEAKS = ['insert into', 'items_ref_unique', 'confidential', 'duplicate key', 'SQLSTATE', '23505', 'physalis:password', 'node_modules', '.ts:', 'stack'];

describe('[api:error-no-internal-detail] the 500 leaks no stack, SQL or driver message', () => {
  it.each(INTERNAL_PROBES.map((probe) => [probe.name, probe] as const))(
    '[api:error-no-internal-detail] %s: a driver error becomes the generic 500, with only code, message and traceId',
    async (_name, probe) => {
      for (const error of [driverError, () => new PersistenceError('23505', 'items_ref_unique')]) {
        const { app, logs } = createTestApp({ core: failingCore(error) });

        const response = await app.request(probe.url, probe.init);

        expect(response.status).toBe(500);
        const body = await response.text();
        const parsed = z.object({ error: z.object({ code: z.literal('internal'), message: z.string(), traceId: z.string() }).strict() }).strict().parse(JSON.parse(body));
        expect(parsed.error.message).toBe('Unexpected error. Try again.');
        expect(parsed.error.traceId).toBe(response.headers.get('X-Trace-Id'));
        for (const leak of LEAKS) expect(body).not.toContain(leak);
        for (const leak of ['insert into', 'confidential', 'duplicate key', 'physalis:password']) expect(logs.text()).not.toContain(leak);
      }
    },
  );

  it('[api:error-no-internal-detail] the database failure when checking the session itself also becomes the generic 500, with no detail', async () => {
    const { app } = createTestApp({ core: { authenticate: () => Promise.reject(driverError()) } });

    const response = await app.request('/me', { headers: BEARER });

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(ErrorResponse.parse(JSON.parse(body)).error).toMatchObject({ code: 'internal', message: 'Unexpected error. Try again.' });
    for (const leak of LEAKS) expect(body).not.toContain(leak);
  });
});

describe('[api:security-headers] nosniff and no-store on every response', () => {
  const expectSecurityHeaders = (response: Response) => {
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  };

  it.each(ROUTES.map((route) => [routeName(route), route] as const))(
    '[api:security-headers] %s with a session: the response carries X-Content-Type-Options: nosniff and Cache-Control: no-store',
    async (_name, route) => {
      const { app } = createTestApp({ core: failingCore(driverError) });

      const response = await app.request(route.url, {
        method: route.method,
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'headers-1', Origin: ORIGIN, ...BEARER },
        ...(route.method === 'GET' ? {} : { body: '{}' }),
      });

      expectSecurityHeaders(response);
    },
  );

  it('[api:security-headers] the upload and the download carry nosniff and no-store with the core failing (database, storage down, large file) and with the download that worked', async () => {
    const file = `/workspaces/${WORKSPACE_ID}/files`;
    const content = `${file}/${ANY_ID}/content`;
    const uploadFailures: (() => Error)[] = [driverError, () => new StorageFailure('unavailable'), () => new StorageFailure('too_large')];
    const downloadFailures: (() => Error)[] = [driverError, () => new StorageFailure('unavailable')];
    const upload: { statuses: number[] } = { statuses: [] };
    const download: { statuses: number[] } = { statuses: [] };

    for (const error of uploadFailures) {
      const { app } = createTestApp({ core: { uploadFile: () => Promise.reject(error()) } });
      const response = await app.request(`${file}?name=a`, { method: 'POST', headers: { ...BEARER, 'Content-Length': '1' }, body: new Blob(['x']).stream(), duplex: 'half' });
      expectSecurityHeaders(response);
      upload.statuses.push(response.status);
    }
    for (const error of downloadFailures) {
      const { app } = createTestApp({ core: { openFile: () => Promise.reject(error()) } });
      const response = await app.request(content, { headers: BEARER });
      expectSecurityHeaders(response);
      download.statuses.push(response.status);
    }
    const png = FileResponse.parse({ id: ANY_ID, ref: 'FILE-1', name: 'a.png', mimeType: 'image/png', sizeBytes: 1, sha256: 'a'.repeat(64), createdAt: '2026-11-18T12:00:00.000Z' });
    const { app } = createTestApp({ core: { openFile: () => Promise.resolve({ file: png, body: new Blob(['x']).stream() }) } });
    const ok = await app.request(content, { headers: BEARER });

    expect(upload.statuses).toEqual([500, 503, 413]);
    expect(download.statuses).toEqual([500, 503]);
    expect(ok.status).toBe(200);
    expectSecurityHeaders(ok);
  });

  it('[api:security-headers] authenticated route that worked, no session (401), refused origin (403), nonexistent route (404) and unexpected error (500)', async () => {
    const { app } = createTestApp({ core: { listWorkspaces: () => Promise.resolve(WORKSPACES), getTask: () => Promise.reject(driverError()) } });

    const responses = [
      await app.request('/me', { headers: BEARER }),
      await app.request('/me'),
      await app.request('/auth/logout', { method: 'POST', headers: { Origin: 'http://evil.example', ...BEARER } }),
      await app.request('/does-not-exist', { headers: BEARER }),
      await app.request(`/workspaces/${WORKSPACE_ID}/tasks/TASK-1`, { headers: BEARER }),
    ];

    expect(responses.map((response) => response.status)).toEqual([200, 401, 403, 404, 500]);
    for (const response of responses) expectSecurityHeaders(response);
  });

  it('[api:security-headers] the /mcp response also carries both headers', async () => {
    const { app } = createTestApp({ core: { authenticateMcpToken: () => Promise.resolve(null) } });

    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer psp_unknown' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect(response.status).toBe(401);
    expectSecurityHeaders(response);
  });

  it('[api:security-headers] one that already sets its own Cache-Control (the backup, no-store) keeps its own, without duplicating it', async () => {
    const overview = BackupOverview.parse({
      evaluation: { level: 'ok', reasons: [] },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: '', rootLabel: null },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: true,
    });
    const { app } = createTestApp({ core: { getBackupOverview: () => Promise.resolve(overview) } });

    const response = await app.request(`/workspaces/${WORKSPACE_ID}/backup`, { headers: BEARER });

    expect(response.status).toBe(200);
    expectSecurityHeaders(response);
  });
});
