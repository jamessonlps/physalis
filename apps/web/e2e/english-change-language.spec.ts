import { expect, test, type Page } from '@playwright/test';

import { api, textAt } from './ai-and-search-kit.ts';
import { fillCredentialsInPortuguese, setProfileLocale, signInWithPortugueseProfile } from './helpers.ts';

test.use({ locale: 'pt-BR' });

test.beforeEach(async ({ request }) => {
  await setProfileLocale(request, 'pt-BR');
});
test.afterEach(async ({ request }) => {
  await setProfileLocale(request, 'en');
});

const isProfileSave = (response: { url: () => string; request: () => { method: () => string } }): boolean =>
  response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/me';

async function chooseLanguage(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: field, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('[e2e:change-language] changing the language in the account reloads the app in the new one, which follows the profile to another session', async ({ page, browser }) => {
  await signInWithPortugueseProfile(page);
  await page.goto('/settings/account');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');

  await page.route('**/api/me', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'e2e', traceId: null } }) })
      : route.fallback(),
  );
  await chooseLanguage(page, 'Idioma', 'English');
  await page.getByRole('button', { name: 'Salvar perfil', exact: true }).click();
  await expect(page.getByText('O perfil não foi salvo', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.getByRole('combobox', { name: 'Idioma', exact: true })).toBeVisible();
  expect(textAt(await api(page, 'GET', '/me'), 'user', 'locale')).toBe('pt-BR');
  await page.unroute('**/api/me');

  await page.reload();
  await chooseLanguage(page, 'Idioma', 'English');
  const saved = page.waitForResponse(isProfileSave);
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Salvar perfil', exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ locale: 'en' });
  await reloaded;

  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('combobox', { name: 'Language', exact: true })).toHaveText('English');
  await expect(page.getByRole('region', { name: 'Profile', exact: true })).toBeVisible();
  await page.goto('/settings/connections');
  await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create connection', exact: true }).first()).toBeVisible();

  const other = await browser.newContext({ locale: 'pt-BR' });
  try {
    const second = await other.newPage();
    await second.goto('/');
    await expect(second.getByRole('heading', { name: 'Entrar no Physalis' })).toBeVisible();
    await expect(second.locator('html')).toHaveAttribute('lang', 'pt-BR');
    let loads = 0;
    second.on('load', () => {
      loads += 1;
    });
    await fillCredentialsInPortuguese(second);
    await expect(second.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
    await expect(second.locator('html')).toHaveAttribute('lang', 'en');
    await second.getByRole('link', { name: 'Archived', exact: true }).click();
    await expect(second.getByRole('heading', { name: 'Archived', level: 1 })).toBeVisible();
    expect(loads, 'the page reloads only once').toBe(1);
  } finally {
    await other.close();
  }

  await page.goto('/settings/account');
  await chooseLanguage(page, 'Language', 'Português (Brasil)');
  const back = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await back;
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.getByRole('combobox', { name: 'Idioma', exact: true })).toHaveText('Português (Brasil)');
});
