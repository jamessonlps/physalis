import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, expect, test } from '@playwright/test';

import { EXPECTED_CSP, watchCsp } from './csp-watch.ts';

test('[prod:pwa-through-caddy] the installable app through Caddy: the manifest as application/manifest+json, the icons, installable in Chromium and no CSP violation', async ({ baseURL }) => {
  if (baseURL === undefined) throw new Error('PROD_BASE_URL is missing');
  const profile = await mkdtemp(join(tmpdir(), 'physalis-prod-pwa-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', baseURL });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const violations = await watchCsp(page);
    const response = await page.goto('/sign-in');
    expect(response?.headers()['content-security-policy']).toBe(EXPECTED_CSP);
    await expect(page.getByRole('heading', { name: 'Sign in to Physalis' })).toBeVisible();

    const cdp = await context.newCDPSession(page);
    const manifest = await cdp.send('Page.getAppManifest', {});
    expect(manifest.url).toBe(new URL('/manifest.webmanifest', baseURL).href);
    expect(manifest.errors).toEqual([]);
    expect((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([]);

    const served = async (path: string) => {
      const answer = await page.request.get(path);
      expect(answer.status(), path).toBe(200);
      return answer.headers();
    };
    const manifestHeaders = await served('/manifest.webmanifest');
    expect(manifestHeaders['content-type']).toBe('application/manifest+json');
    expect(manifestHeaders['cache-control']).toBe('no-cache');
    for (const path of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/icon-maskable-1024.png', '/icons/favicon-32.png', '/apple-touch-icon.png']) {
      expect((await served(path))['content-type'], path).toBe('image/png');
    }
    expect((await served('/favicon.svg'))['content-type']).toBe('image/svg+xml');

    expect(violations).toEqual([]);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
