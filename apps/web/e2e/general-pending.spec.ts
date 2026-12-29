import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { requireEnv, signIn, uniqueName } from './helpers.ts';
import { createListApi, createTaskApi, openApi } from './organize-api.ts';

const run = promisify(execFile);

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const SEARCH_ROUTE = /\/api\/workspaces\/[^/]+\/search(\?|$)/;

test('[e2e:palette-quick-error] with the network down, the palette’s error appears right after the pause, with no retry', async ({ page }) => {
  const token = uniqueName('Palette');
  const listName = `List ${token}`;
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, listName);
  await createTaskApi(api, list.id, `Task ${token}`);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  const urlBefore = page.url();

  let calls = 0;
  await page.route(SEARCH_ROUTE, async (route) => {
    calls += 1;
    await route.abort();
  });
  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByPlaceholder('Search for a task, ref, list, or action').fill(token);

  await expect(palette.getByRole('alert').getByText("Couldn't search tasks and docs.")).toBeVisible({ timeout: 2_000 });
  expect(calls).toBe(1);
  expect(page.url()).toBe(urlBefore);
  await expect(palette.getByText('Nothing found')).toHaveCount(0);
  await expect(palette.getByRole('option', { name: new RegExp(listName) })).toBeVisible();
});

test('[e2e:palette-session-expired] the session revoked through the API leads to the "Your session expired" screen when typing in the palette', async ({ page, request }) => {
  await signIn(page);
  const cookies = await page.context().cookies();
  const session = cookies.find((cookie) => cookie.name === 'physalis_session');
  if (session === undefined) throw new Error('the page has no session cookie');

  const logout = await request.post('/api/auth/logout', { headers: { Cookie: `physalis_session=${session.value}`, Origin: requireEnv('E2E_BASE_URL') } });
  expect(logout.status()).toBeLessThan(300);

  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const searched = page.waitForResponse((response) => SEARCH_ROUTE.test(response.url()));
  await palette.getByPlaceholder('Search for a task, ref, list, or action').fill('session');
  expect((await searched).status()).toBe(401);
  await expect(page).toHaveURL(/\/state\/session-expired$/);
  await expect(page.getByText('Your session expired', { exact: true })).toBeVisible();
  await expect(page.getByText("Couldn't search tasks and docs.")).toHaveCount(0);
  expect((await page.request.get('/api/me')).status()).toBe(401);
});

test('[e2e:search-missing-list] a list that does not exist in the "Search" URL does not break the screen', async ({ page }) => {
  const title = uniqueName('Found list');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${title}`);
  await createTaskApi(api, list.id, title);
  const missing = '00000000-0000-4000-8000-00000000dead';
  const notFound: string[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/search') && response.status() === 404) notFound.push(response.url());
  });
  const results = page.getByRole('region', { name: 'Results' });

  await page.goto(`/search?q=${encodeURIComponent(title)}&lists=${missing}`);
  await expect(results.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("Search didn't respond")).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('lists')).toBe(missing);

  await page.goto(`/search?q=${encodeURIComponent(title)}&lists=${list.id},${missing}`);
  await expect(results.getByRole('button', { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("Search didn't respond")).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Search filters' }).getByRole('button', { name: /^Lists:/ })).toContainText(`List ${title}`);
  expect(notFound).toEqual([]);
});

async function actAsOps(...outcome: readonly string[]): Promise<{ taken: boolean; recorded: boolean }> {
  const options = { cwd: REPO_ROOT, env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: requireEnv('E2E_DATABASE_URL') } };
  const stdout = await run(process.execPath, ['packages/testing/src/backup-ops-main.ts', ...outcome], options).then(
    (done) => done.stdout,
    (failure: unknown) => {
      const text = typeof failure === 'object' && failure !== null && 'stdout' in failure && typeof failure.stdout === 'string' ? failure.stdout : '';
      if (text === '') throw failure;
      return text;
    },
  );
  const parsed: unknown = JSON.parse(stdout);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('the ops entry point did not answer JSON');
  const taken = 'taken' in parsed ? parsed.taken : undefined;
  const recorded = 'recorded' in parsed ? parsed.recorded : undefined;
  if (typeof taken !== 'boolean' || typeof recorded !== 'boolean') throw new Error('the ops entry point answered outside the format');
  return { taken, recorded };
}

test('[e2e:backup-validation] "Validate access" turns into "Access validated", or into the error code’s sentence, without reloading the page', async ({ page }) => {
  await page.clock.install();
  await signIn(page);
  await page.goto('/settings/backup');
  await expect(page.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: /Local folder/ }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Destination saved', { exact: true })).toBeVisible();
  await actAsOps('ok');
  await page.goto('/settings/backup');
  await expect(page.getByRole('button', { name: 'Validate access' })).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window, { e2eMarker: 'same page' });
  });
  const marker = (): Promise<string> => page.evaluate(() => String(Reflect.get(window, 'e2eMarker')));
  const validating = page.getByRole('status').filter({ hasText: 'Validating…' });

  const requested = page.waitForResponse((response) => response.url().endsWith('/backup/destination/validation') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Validate access' }).click();
  expect((await requested).status()).toBe(200);
  await expect(validating).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validating…' })).toBeVisible();
  expect(await actAsOps('ok')).toEqual({ taken: true, recorded: true });
  await expect(page.getByText('Access validated', { exact: true })).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText(/^Checked on [A-Z][a-z]{2} \d{1,2}, \d{4}/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate access' })).toBeVisible();
  expect(await marker()).toBe('same page');

  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/backup')) reads.push(request.url());
  });
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await page.clock.runFor(10_000);
  await page.evaluate(() => 0);
  expect(reads).toEqual([]);
  await page.clock.runFor(55_000);
  await expect.poll(() => reads.length).toBe(1);
  await page.clock.resume();

  await page.getByRole('button', { name: 'Validate access' }).click();
  await expect(validating).toBeVisible();
  expect(await actAsOps('failed', 'access_denied')).toEqual({ taken: true, recorded: true });
  await expect(page.getByText('Validation failed', { exact: true })).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText("These credentials don't have permission to write to this bucket. Check the key's permissions.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Validate access' })).toBeVisible();
  expect(await marker()).toBe('same page');
});
