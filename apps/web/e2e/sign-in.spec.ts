import { expect, test } from '@playwright/test';

import { USER_NAME } from './helpers.ts';
import { fillCredentials, signIn } from './ai-and-search-kit.ts';

test('[e2e:sign-in] signs in with the seed user, keeps the session on reload and signs out', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();

  await fillCredentials(page, 'password-that-does-not-match');
  await expect(page.getByText("Email or password doesn't match")).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in/);

  await fillCredentials(page);
  await expect(page.getByText(`You signed in as ${USER_NAME}`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Navigation' }).getByText(USER_NAME)).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(200);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);
  await page.goto('/search');
  await expect(page).toHaveURL(/\/sign-in/);
});

test('[e2e:sign-in] after signing out, signing in again opens the app', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  await fillCredentials(page);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
});
