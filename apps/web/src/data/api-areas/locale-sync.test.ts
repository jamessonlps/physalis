import { forceLocale } from '@physalis/i18n/testing';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient } from '../../api/core/client';

const ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const meIn = (locale: string) => ({
  user: { id: ID, email: 'ana@example.com', timezone: 'UTC', locale },
  workspaces: [{ id: ID, name: 'Home', role: 'owner', actor: { id: ID, name: 'Ana' } }],
});
const PROFILE = { name: 'Ana', email: 'ana@example.com', timeZone: 'UTC' };
const REQUEST = { ...PROFILE, password: 'long-test-password', workspace: 'Home' };

let events: string[] = [];
let stored = new Map<string, string>();
let writable = true;

beforeEach(() => {
  events = [];
  stored = new Map();
  writable = true;
  forceLocale(undefined);
  vi.stubGlobal('navigator', { languages: ['pt-BR'] });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (!writable) throw new Error('blocked');
      stored.set(key, value);
      events.push(`store ${value}`);
    },
  });
  vi.stubGlobal('location', { reload: () => events.push('reload') });
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  forceLocale('pt-BR');
});

async function loadPage() {
  vi.resetModules();
  const { requireSession } = await import('../session');
  const account = await import('./account');
  const { queryKeys } = await import('../../api/query-keys/index');
  const { locale } = await import('@physalis/i18n');
  return { requireSession, ...account, queryKeys, locale };
}

async function openApp(profileLocale: string) {
  const page = await loadPage();
  const queryClient = new QueryClient();
  queryClient.setQueryData(page.queryKeys.me, meIn(profileLocale));
  await page.requireSession(queryClient, { pathname: '/', href: '/' });
  return page;
}

function server(status: number, body: unknown) {
  const bodies: unknown[] = [];
  const client = createApiClient({
    createKey: () => 'key',
    maxWriteAttempts: 1,
    fetch: (_input, init) => {
      events.push(init?.method ?? 'GET');
      bodies.push(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    },
  });
  return { client, bodies };
}

describe('[web:locale-sync] the language of the profile when the session loads', () => {
  it('[web:locale-sync] the same language changes nothing', async () => {
    await openApp('pt-BR');

    expect(events).toEqual([]);
  });

  it('[web:locale-sync] another language is stored and the page reloads once: the next load already reads it', async () => {
    await openApp('en');
    expect(events).toEqual(['store en', 'reload']);

    const next = await openApp('en');

    expect(next.locale).toBe('en');
    expect(events).toEqual(['store en', 'reload']);
  });

  it('[web:locale-sync] when the local copy cannot be written, the page stays in its language and never reloads', async () => {
    writable = false;

    const page = await openApp('en');
    await openApp('en');

    expect(page.locale).toBe('pt-BR');
    expect(events).toEqual([]);
  });
});

describe('[web:first-access-locale] the first access', () => {
  it.each(['pt-BR', 'en'])('[web:first-access-locale] sends the language of the screen (%s)', async (language) => {
    vi.stubGlobal('navigator', { languages: [language] });
    const page = await loadPage();
    const { client, bodies } = server(201, meIn(language));

    await page.completeFirstAccess(new QueryClient(), client, REQUEST);

    expect(bodies).toEqual([expect.objectContaining({ locale: language })]);
  });
});

describe('[web:account-locale] the language saved in the account', () => {
  it('[web:account-locale] writes to the profile first and only then changes the language of the page', async () => {
    const page = await loadPage();
    const { client, bodies } = server(200, meIn('en'));

    expect(await page.saveOwnProfile(new QueryClient(), client, { ...PROFILE, locale: 'en' }, PROFILE.email)).toEqual({ ok: true });

    expect(bodies).toEqual([expect.objectContaining({ locale: 'en' })]);
    expect(events).toEqual(['PATCH', 'store en', 'reload']);
  });

  it('[web:account-locale] when the profile is not saved, the language stays', async () => {
    const page = await loadPage();
    const { client } = server(500, { error: { code: 'internal', message: 'x', traceId: '4bf92f3577b34da6a3ce929d0e0e4736' } });

    const result = await page.saveOwnProfile(new QueryClient(), client, { ...PROFILE, locale: 'en' }, PROFILE.email);

    expect(result.ok).toBe(false);
    expect(events).toEqual(['PATCH']);
    expect(stored.size).toBe(0);
  });
});
