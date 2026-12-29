import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} missing: run the E2E with "pnpm --filter @physalis/web run e2e".`);
  return value;
}

export const USER_NAME = 'Dev Physalis';

export function uniqueName(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export async function fillCredentials(page: Page, password = requireEnv('E2E_PASSWORD')): Promise<void> {
  await page.getByLabel('Email', { exact: true }).fill(requireEnv('E2E_EMAIL'));
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await fillCredentials(page);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
}

export async function createList(page: Page, name: string, view: 'board' | 'list' = 'list'): Promise<void> {
  await page.getByRole('button', { name: 'Actions for Product' }).click();
  await page.getByRole('menuitem', { name: 'New list' }).click();
  await page.getByRole('textbox', { name: 'List name' }).fill(name);
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/lists\/[0-9a-f-]{36}\/board$/);
  if (view === 'list') {
    await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('link', { name: 'List', exact: true }).click();
    await expect(page).toHaveURL(/\/lists\/[0-9a-f-]{36}$/);
  }
}

export async function addTasks(page: Page, titles: readonly string[]): Promise<void> {
  const field = page.getByRole('textbox', { name: /^New task in / });
  for (const title of titles) {
    await page.getByRole('button', { name: 'Add task' }).first().click();
    await field.fill(title);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field).toBeHidden();
  }
}

export function statusRegion(page: Page, status: string): Locator {
  return page.getByRole('region', { name: new RegExp(`^${status}( \\d+)?$`) });
}

export function taskPanel(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Task panel' });
}

export async function renameTaskInPanel(page: Page, title: string): Promise<void> {
  await taskPanel(page).getByRole('heading', { level: 2 }).getByRole('button').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
}

export async function expectPeriodPage(page: Page, connectionName: string): Promise<void> {
  await expect(page.getByRole('heading', { name: 'Work period', level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: connectionName, exact: true }).first()).toBeVisible();
}

export async function setProfileLocale(request: APIRequestContext, locale: 'en' | 'pt-BR'): Promise<void> {
  const headers = { Origin: requireEnv('E2E_BASE_URL') };
  const login = await request.post('/api/auth/login', { data: { email: requireEnv('E2E_EMAIL'), password: requireEnv('E2E_PASSWORD') }, headers });
  expect(login.status(), 'login to change the profile language').toBe(200);
  const saved = await request.patch('/api/me', { data: { locale }, headers: { ...headers, 'Idempotency-Key': randomUUID() } });
  expect(saved.status(), 'PATCH /api/me locale').toBe(200);
}

export async function fillCredentialsInPortuguese(page: Page): Promise<void> {
  await page.getByLabel('E-mail', { exact: true }).fill(requireEnv('E2E_EMAIL'));
  await page.getByLabel('Senha', { exact: true }).fill(requireEnv('E2E_PASSWORD'));
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

export async function signInWithPortugueseProfile(page: Page): Promise<void> {
  await page.goto('/');
  await fillCredentialsInPortuguese(page);
  await expect(page.getByRole('heading', { name: 'Meu trabalho', level: 1 })).toBeVisible();
}
