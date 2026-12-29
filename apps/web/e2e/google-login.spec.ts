import { createHash, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { requireEnv } from './helpers.ts';
import { at, signIn, textAt } from './ai-and-search-kit.ts';

const OIDC_URL = requireEnv('E2E_OIDC_URL');
const BASE_URL = requireEnv('E2E_BASE_URL');
const SEED_EMAIL = requireEnv('E2E_EMAIL');
const GOOGLE_ERROR_TITLE = "Couldn't sign in with Google";

interface Profile {
  readonly sub: string;
  readonly email: string | null;
  readonly email_verified: boolean;
}

async function setProfile(request: APIRequestContext, profile: Profile): Promise<void> {
  const response = await request.post(`${OIDC_URL}/__test/profile`, { data: { ...profile, defect: null } });
  expect(response.status()).toBe(204);
}

function newSub(): string {
  return `e2e-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

function trackRedirects(page: Page): { start: { status: number; location: string | undefined } | null; callback: { status: number; location: string | undefined } | null } {
  const seen: { start: { status: number; location: string | undefined } | null; callback: { status: number; location: string | undefined } | null } = { start: null, callback: null };
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname === '/api/auth/google/start') seen.start = { status: response.status(), location: response.headers()['location'] };
    if (url.pathname === '/api/auth/google/callback') seen.callback = { status: response.status(), location: response.headers()['location'] };
  });
  return seen;
}

async function cookieNames(page: Page): Promise<string[]> {
  return (await page.context().cookies()).map((cookie) => cookie.name);
}

async function seedAccount(request: APIRequestContext): Promise<unknown> {
  const login = await request.post(`${BASE_URL}/api/auth/login`, { data: { email: SEED_EMAIL, password: requireEnv('E2E_PASSWORD') }, headers: { Origin: BASE_URL } });
  expect(login.status()).toBe(200);
  const me = await request.get(`${BASE_URL}/api/me`);
  expect(me.status()).toBe(200);
  return me.json();
}

test('[e2e:sign-in-with-fake-google] the button leads to the fake and returns to "My work"; after signing out, the same sub with another email also signs in', async ({ page, request }) => {
  const sub = `e2e-seed-${createHash('sha256').update(requireEnv('E2E_PASSWORD')).digest('hex').slice(0, 16)}`;
  await setProfile(request, { sub, email: SEED_EMAIL.replace('dev@', 'DEV@'), email_verified: true });
  const redirects = trackRedirects(page);

  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await expect(page.getByText(GOOGLE_ERROR_TITLE)).toHaveCount(0);

  expect(redirects.start?.status).toBe(302);
  const authorize = new URL(redirects.start?.location ?? 'no-location');
  expect(`${authorize.origin}${authorize.pathname}`).toBe(`${OIDC_URL}/authorize`);
  expect(authorize.searchParams.get('response_type')).toBe('code');
  expect(authorize.searchParams.get('scope')).toBe('openid email');
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorize.searchParams.get('prompt')).toBe('select_account');
  for (const name of ['state', 'nonce', 'code_challenge']) expect(authorize.searchParams.get(name) ?? '').not.toBe('');
  expect(redirects.callback?.status).toBe(302);
  expect(new URL(redirects.callback?.location ?? 'no-location', BASE_URL).pathname).toBe('/');

  const cookies = await page.context().cookies();
  const session = cookies.find((cookie) => cookie.name === 'physalis_session');
  expect(session).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
  expect(cookies.map((cookie) => cookie.name)).not.toContain('physalis_google_oidc');
  const me: unknown = await (await page.request.get('/api/me')).json();
  expect(textAt(me, 'user', 'email')).toBe(SEED_EMAIL);
  const userId = textAt(me, 'user', 'id');

  const out = await page.request.post('/api/auth/logout', { headers: { Origin: BASE_URL, 'Idempotency-Key': randomUUID() } });
  expect(out.status()).toBeLessThan(300);
  expect((await page.request.get('/api/me')).status()).toBe(401);

  await setProfile(request, { sub, email: `other-${randomUUID().slice(0, 8)}@e2e.physalis.local`, email_verified: false });
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  const again: unknown = await (await page.request.get('/api/me')).json();
  expect(textAt(again, 'user', 'id')).toBe(userId);
  expect(textAt(again, 'user', 'email')).toBe(SEED_EMAIL);
  await expect(page.getByText(GOOGLE_ERROR_TITLE)).toHaveCount(0);
});

test('[e2e:google-no-linked-account] the unknown email returns to "Sign in" with the sentence and /api/me stays 401, with no new user', async ({ page, request }) => {
  const before = await seedAccount(request);
  await setProfile(request, { sub: newSub(), email: `nobody-${randomUUID().slice(0, 8)}@e2e.physalis.local`, email_verified: true });
  const redirects = trackRedirects(page);
  await page.context().clearCookies();

  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);
  expect(redirects.callback?.status).toBe(302);
  expect(redirects.callback?.location).toContain('/sign-in?google=no_linked_account');
  const alert = page.getByRole('alert').filter({ hasText: GOOGLE_ERROR_TITLE });
  await expect(alert).toBeVisible();
  await expect(alert.getByText("This Google account isn't linked to any account here.")).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
  expect(await cookieNames(page)).not.toContain('physalis_session');
  expect(await cookieNames(page)).not.toContain('physalis_google_oidc');

  const after = await seedAccount(request);
  expect(at(after, 'workspaces')).toEqual(at(before, 'workspaces'));
  expect(at(after, 'user', 'id')).toEqual(at(before, 'user', 'id'));
});

test('[e2e:google-unverified-email] the seed email unverified returns to "Sign in" with the sentence, with no session and without linking the sub', async ({ page, request }) => {
  const sub = newSub();
  await setProfile(request, { sub, email: SEED_EMAIL, email_verified: false });
  const redirects = trackRedirects(page);

  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);
  expect(redirects.callback?.status).toBe(302);
  expect(redirects.callback?.location).toContain('/sign-in?google=email_not_verified');
  const alert = page.getByRole('alert').filter({ hasText: GOOGLE_ERROR_TITLE });
  await expect(alert.getByText("Google hasn't confirmed your email yet.")).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
  expect(await cookieNames(page)).not.toContain('physalis_session');

  await setProfile(request, { sub, email: null, email_verified: true });
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);
  expect(redirects.callback?.location).toContain('/sign-in?google=');
  expect((await page.request.get('/api/me')).status()).toBe(401);
  await signIn(page);
});
