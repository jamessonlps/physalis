import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { chatPanel } from './ai-and-search-kit.ts';
import { signIn } from './helpers.ts';

const HEX = /^#[0-9a-f]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

async function readManifest(request: APIRequestContext): Promise<Record<string, unknown>> {
  const response = await request.get('/manifest.webmanifest');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('application/manifest+json');
  const manifest: unknown = await response.json();
  if (!isRecord(manifest)) throw new Error('the manifest is not a JSON object');
  return manifest;
}

async function expectServed(request: APIRequestContext, path: string, type: string): Promise<void> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  expect(response.headers()['content-type'], path).toBe(type);
}

test('[e2e:pwa-installable] Chromium finds the app installable: the manifest reads with no error and every icon answers with its type', async ({ baseURL }) => {
  if (baseURL === undefined) throw new Error('E2E_BASE_URL is missing');
  const profile = await mkdtemp(join(tmpdir(), 'physalis-pwa-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', baseURL });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();

    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send('Page.getAppManifest', {});
    expect(manifest.url).toBe(new URL('/manifest.webmanifest', baseURL).href);
    expect(manifest.errors).toEqual([]);
    expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);

    const content = await readManifest(page.request);
    expect(content).toMatchObject({ id: '/', name: 'Physalis', start_url: '/', scope: '/', display: 'standalone', lang: 'en' });
    expect(content['theme_color']).toMatch(HEX);
    const icons = records(content['icons']);
    expect(icons.map((icon) => [icon['purpose'], icon['sizes']])).toEqual([
      ['any', '192x192'],
      ['any', '512x512'],
      ['maskable', '512x512'],
      ['maskable', '1024x1024'],
    ]);
    for (const icon of icons) await expectServed(page.request, String(icon['src']), 'image/png');

    const links = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]').evaluateAll((elements) =>
      elements.map((element) => [element.getAttribute('rel'), element.getAttribute('href'), element.getAttribute('type')]),
    );
    expect(links).toEqual([
      ['icon', '/icons/favicon-32.png', 'image/png'],
      ['icon', '/favicon.svg', 'image/svg+xml'],
      ['apple-touch-icon', '/apple-touch-icon.png', null],
    ]);
    await expectServed(page.request, '/icons/favicon-32.png', 'image/png');
    await expectServed(page.request, '/favicon.svg', 'image/svg+xml');
    await expectServed(page.request, '/apple-touch-icon.png', 'image/png');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

async function themeColors(page: Page): Promise<{ light: string; dark: string }> {
  const meta = page.locator('meta[name="theme-color"]');
  const light = (await meta.getAttribute('data-light')) ?? '';
  const dark = (await meta.getAttribute('data-dark')) ?? '';
  expect(light).toMatch(HEX);
  expect(dark).toMatch(HEX);
  expect(dark).not.toBe(light);
  return { light, dark };
}

test('[e2e:pwa-theme-color] the title bar color follows the applied theme: before the app loads, when the person picks one and with the system', async ({ page }) => {
  const meta = page.locator('meta[name="theme-color"]');
  const html = page.locator('html');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route(/\/assets\/.+\.js$/, (route) => route.abort());
  await page.goto('/sign-in');
  const { light, dark } = await themeColors(page);
  await expect(meta).toHaveAttribute('content', dark);
  await expect(html).toHaveClass(/(^| )dark( |$)/);
  await page.evaluate(() => {
    localStorage.setItem('physalis:theme', 'light');
  });
  await page.reload();
  await expect(meta).toHaveAttribute('content', light);
  await expect(html).not.toHaveClass(/(^| )dark( |$)/);
  await page.evaluate(() => {
    localStorage.removeItem('physalis:theme');
  });
  await page.unroute(/\/assets\/.+\.js$/);

  await signIn(page);
  await expect(meta).toHaveAttribute('content', dark);
  await page.getByRole('button', { name: 'Theme', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(meta).toHaveAttribute('content', light);
  await expect(html).not.toHaveClass(/(^| )dark( |$)/);
  await page.getByRole('button', { name: 'Theme', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Match system' }).click();
  await expect(meta).toHaveAttribute('content', dark);

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(meta).toHaveAttribute('content', light);
  await expect(html).not.toHaveClass(/(^| )dark( |$)/);
});

test('[e2e:pwa-shortcuts] each shortcut of the manifest opens its screen', async ({ page }) => {
  await signIn(page);
  const shortcuts = records((await readManifest(page.request))['shortcuts']);
  expect(shortcuts.map((shortcut) => [shortcut['name'], shortcut['url']])).toEqual([
    ['New conversation', '/?chat=new'],
    ['Notifications', '/notifications'],
  ]);

  await page.goto('/?chat=new');
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await expect(chatPanel(page)).toBeVisible();
  await expect(page).toHaveURL(/[?&]chat=new(&|$)/);

  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
});
