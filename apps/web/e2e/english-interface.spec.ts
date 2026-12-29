import { expect, test, type Page } from '@playwright/test';

import { signIn } from './helpers.ts';

test.use({ locale: 'en-US' });

const storedLocale = (page: Page): Promise<string | null> => page.evaluate(() => localStorage.getItem('physalis:locale'));

test('[e2e:english-interface] with the browser in English the interface speaks English, and the local copy of the language wins over the browser', async ({ page, context }) => {
  const chunks: string[] = [];
  const failures: string[] = [];
  page.on('request', (sent) => {
    const match = /\/assets\/(en|pt-BR)-[^/]*\.js$/.exec(new URL(sent.url()).pathname);
    if (match?.[1] !== undefined) chunks.push(match[1]);
  });
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) failures.push(message.text());
  });

  await signIn(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.goto('/does-not-exist');
  await expect(page.getByText('Page not found', { exact: true })).toBeVisible();
  await expect(page.getByText("This address doesn't match any screen in Physalis.", { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to My work', exact: true }).or(page.getByRole('button', { name: 'Go to My work', exact: true }))).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await storedLocale(page), 'the detection does not write the local copy').toBeNull();

  await page.goto('/tasks/TASK-999999');
  await expect(page.getByText('Task not found', { exact: true })).toBeVisible();
  await expect(page.getByText("doesn't exist or was archived. Check the ref in the link or search by title.")).toContainText(
    "TASK-999999 doesn't exist or was archived. Check the ref in the link or search by title.",
  );
  await expect(page.getByRole('link', { name: 'Search TASK-999999' }).or(page.getByRole('button', { name: 'Search TASK-999999' }))).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to My work', exact: true }).or(page.getByRole('button', { name: 'Go to My work', exact: true }))).toBeVisible();
  expect(new Set(chunks), 'only the chunk of the active language').toEqual(new Set(['en']));

  await context.clearCookies();
  await page.evaluate(() => {
    localStorage.setItem('physalis:locale', 'pt-BR');
  });
  chunks.length = 0;
  await page.goto('/does-not-exist');
  await expect(page.getByText('Página não encontrada', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ir para Meu trabalho', exact: true }).or(page.getByRole('button', { name: 'Ir para Meu trabalho', exact: true }))).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  expect(new Set(chunks), 'only the chunk of the chosen language').toEqual(new Set(['pt-BR']));

  expect(failures).toEqual([]);
});
