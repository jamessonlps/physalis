import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { requireEnv, uniqueName } from './helpers.ts';

const ACCOUNT_EMAIL = requireEnv('E2E_ACCOUNT_EMAIL');
const ORIGINAL = requireEnv('E2E_ACCOUNT_PASSWORD');
const ALTERNATE = `${ORIGINAL}-changed`;
const BASE_URL = requireEnv('E2E_BASE_URL');

async function workingPassword(request: APIRequestContext): Promise<string> {
  for (const password of [ORIGINAL, ALTERNATE]) {
    const response = await request.post('/api/auth/login', { data: { email: ACCOUNT_EMAIL, password }, headers: { Origin: BASE_URL } });
    if (response.status() === 200) return password;
  }
  throw new Error('none of the throwaway account passwords logs in');
}

async function signInAs(page: Page, password: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Email', { exact: true }).fill(ACCOUNT_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function call(page: Page, method: 'POST' | 'PATCH', path: string, data: unknown): Promise<unknown> {
  const response = await page.request.fetch(`/api${path}`, { method, data, headers: { 'Idempotency-Key': randomUUID(), Origin: BASE_URL } });
  expect(response.status(), path).toBeLessThan(300);
  return response.json();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function field(body: unknown, ...path: string[]): string {
  let current: unknown = body;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  if (typeof current !== 'string') throw new Error(`the response does not carry ${path.join('.')}`);
  return current;
}

async function chooseTimeZone(page: Page, label: string): Promise<void> {
  await page.getByRole('region', { name: 'Profile', exact: true }).getByRole('combobox', { name: 'Time zone' }).click();
  await page.getByRole('option', { name: label }).click();
}

test('[e2e:account-profile-and-password] name and time zone show on the screen and in the sidebar; the email asks for the current password; the password change revokes the token and applies on the next login', async ({ page, request }) => {
  const password = await workingPassword(request);
  const next = password === ORIGINAL ? ALTERNATE : ORIGINAL;
  await signInAs(page, password);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();

  const workspaceId = field(await (await page.request.get('/api/me')).json(), 'workspaces', '0', 'id');
  const tokenName = uniqueName('Account token');
  await call(page, 'POST', `/workspaces/${workspaceId}/connections`, { name: tokenName, scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 });
  await page.goto('/settings/connections');
  await expect(page.getByText(tokenName)).toBeVisible();

  await page.goto('/settings/account');
  const profile = page.getByRole('region', { name: 'Profile', exact: true });
  const name = uniqueName('Person');
  await profile.getByLabel('Name').fill(name);
  await chooseTimeZone(page, 'Lisbon');
  await profile.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Navigation' }).getByText(name)).toBeVisible();
  await page.reload();
  await expect(profile.getByLabel('Name')).toHaveValue(name);
  await expect(profile.getByRole('combobox', { name: 'Time zone' })).toHaveText('Lisbon');

  await expect(profile.getByLabel('Current password')).toHaveCount(0);
  await profile.getByLabel('Email').fill(`other-${randomUUID().slice(0, 8)}@e2e.physalis.local`);
  await expect(profile.getByLabel('Current password')).toBeVisible();
  await profile.getByLabel('Current password').fill('not-the-current-password');
  await profile.getByRole('button', { name: 'Save profile' }).click();
  await expect(profile.getByText('The current password is wrong. Nothing was changed.')).toBeVisible();
  await profile.getByRole('button', { name: 'Undo' }).click();
  await expect(profile.getByLabel('Email')).toHaveValue(ACCOUNT_EMAIL);

  const security = page.getByRole('region', { name: 'Password', exact: true });
  await security.getByLabel('Current password', { exact: true }).fill('not-the-current-password');
  await security.getByLabel('New password', { exact: true }).fill(next);
  await security.getByLabel('Repeat the new password', { exact: true }).fill(next);
  await security.getByRole('button', { name: 'Change password' }).click();
  await expect(security.getByText('The current password is wrong. Nothing was changed.')).toBeVisible();
  await security.getByLabel('Current password', { exact: true }).fill(password);
  await security.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Password changed')).toBeVisible();

  const tokensRead = page.waitForResponse((response) => response.url().includes('/connections') && response.request().method() === 'GET' && response.ok());
  await page.goto('/settings/connections');
  await tokensRead;
  const revoked = page.getByRole('region', { name: 'Revoked' });
  await expect(revoked.getByText(tokenName)).toBeVisible();
  await expect(revoked.locator('[data-slot="badge"]').getByText('Revoked', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await signInAs(page, password);
  await expect(page.getByText("Email or password doesn't match")).toBeVisible();
  await signInAs(page, next);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
});

test('[e2e:profile-timezone-today] with the clock fixed, changing the profile time zone changes the today of "My work" and the date shown on the task row', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2026-11-12T01:30:00.000Z'));
  await signInAs(page, await workingPassword(request));
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();

  const workspaceId = field(await (await page.request.get('/api/me')).json(), 'workspaces', '0', 'id');
  await call(page, 'PATCH', '/me', { timezone: 'America/Sao_Paulo' });
  const spaceId = field(await call(page, 'POST', `/workspaces/${workspaceId}/spaces`, { name: uniqueName('Space of the time zone') }), 'id');
  const listId = field(await call(page, 'POST', `/workspaces/${workspaceId}/lists`, { spaceId, name: uniqueName('List of the time zone') }), 'id');
  const title = uniqueName('Due on 11/11');
  await call(page, 'POST', `/workspaces/${workspaceId}/tasks`, { listId, title, dueDate: '2026-11-11' });
  const before = uniqueName('Due on 07/11');
  await call(page, 'POST', `/workspaces/${workspaceId}/tasks`, { listId, title: before, dueDate: '2026-11-07' });
  const rowOf = (name: RegExp, task: string) =>
    page.getByRole('region', { name }).locator('[data-slot="task-row"]').filter({ hasText: task });

  const inSaoPaulo = page.waitForRequest(
    (sent) => sent.url().includes('/my-work?') && sent.url().includes('today=2026-11-11') && sent.url().includes('weekStart=2026-11-08'),
  );
  await page.goto('/');
  await inSaoPaulo;
  await expect(rowOf(/^Week/, title).getByText('Today', { exact: true })).toBeVisible();
  await expect(rowOf(/^Overdue/, before)).toHaveCount(1);

  await page.goto('/settings/account');
  await chooseTimeZone(page, 'Lisbon');
  await page.getByRole('region', { name: 'Profile', exact: true }).getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByText('Profile saved')).toBeVisible();
  const inLisbon = page.waitForRequest(
    (sent) => sent.url().includes('/my-work?') && sent.url().includes('today=2026-11-12') && sent.url().includes('weekStart=2026-11-08'),
  );
  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^My work/ }).click();
  await inLisbon;
  await expect(rowOf(/^Week/, title).getByText('Yesterday', { exact: true })).toBeVisible();
  await expect(rowOf(/^Overdue/, before)).toHaveCount(1);
  await expect(rowOf(/^Overdue/, title)).toHaveCount(0);
});

test('[e2e:first-access] with the seed (a user already exists), "Sign in" does not show the first access and the address leads to "Sign in"', async ({ page }) => {
  const status = page.waitForResponse((response) => response.url().endsWith('/api/auth/first-access') && response.request().method() === 'GET');
  await page.goto('/sign-in');
  expect(await (await status).json()).toEqual({ open: false });
  await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create the account and workspace' })).toHaveCount(0);

  await page.goto('/first-access');
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();
});
