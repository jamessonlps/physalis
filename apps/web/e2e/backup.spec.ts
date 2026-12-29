import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';

import { signIn } from './helpers.ts';

const ROOT_LABEL = '/home/e2e/Physalis/backups';

test('[e2e:backup-notice] the banner at the top gives the reason and leads to the backup screen, which shows the empty state and the stopped service', async ({ page }) => {
  await signIn(page);

  const warning = page.getByRole('region', { name: 'Backup notice' });
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('Backup warning');
  await expect(warning).toContainText("There hasn't been a backup yet.");
  await expect(warning.getByRole('button')).toHaveCount(0);

  await warning.getByRole('link', { name: 'See the backup' }).click();

  await expect(page).toHaveURL(/\/settings\/backup$/);
  await expect(page.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();
  await expect(page.getByText('There has never been a backup.')).toBeVisible();
  await expect(page.getByText('No restore has been tested.')).toBeVisible();
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await expect(page.getByText('Warning', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Warning reasons' })).toContainText('The backup service is stopped.');
  await expect(page.getByRole('region', { name: 'Backup notice' })).toBeVisible();
});

test('[e2e:backup-destination] saves the folder, shows the backup service unavailable on S3 with a secret and the network never returns the typed secret', async ({ page }) => {
  const secret = `Sg${randomBytes(18).toString('hex')}`;
  const bodies: string[] = [];
  const reads: Promise<void>[] = [];
  page.on('response', (response) => {
    if (!response.url().includes('/api/')) return;
    if ((response.headers()['content-type'] ?? '').includes('text/event-stream')) return;
    reads.push(
      response.text().then(
        (text) => {
          bodies.push(text);
        },
        () => undefined,
      ),
    );
  });

  await signIn(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Backup' }).click();
  await expect(page.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();

  await page.getByRole('radio', { name: /Local folder/ }).click();
  await expect(page.getByText('Chosen folder', { exact: true })).toBeVisible();
  await expect(page.getByText(/sync client \(OneDrive or Google Drive\)/)).toBeVisible();
  await expect(page.getByText('.env.uso')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Destination saved', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Backup notice' })).toBeVisible();

  await page.getByRole('radio', { name: /S3 bucket/ }).click();
  await page.getByLabel('Endpoint').fill('https://s3.example.test');
  await page.getByLabel('Region').fill('us-east-1');
  await page.getByLabel('Bucket', { exact: true }).fill('my-test-bucket');
  await page.getByLabel('Prefix').fill('physalis/');
  await page.getByLabel('Access key ID').fill('AKIAEXAMPLE');
  await page.getByLabel('Secret', { exact: true }).fill(secret);
  const save = page.waitForResponse((response) => response.url().includes('/backup/destination') && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await save).status()).toBe(409);

  await expect(page.getByRole('alert').filter({ hasText: "The destination wasn't saved" })).toContainText("The backup service isn't available");

  await Promise.all(reads);
  expect(bodies.length).toBeGreaterThan(0);
  for (const body of bodies) expect(body).not.toContain(secret);
  await expect(page.getByText(secret)).toHaveCount(0);
});

async function openBackupScreen(page: Page): Promise<void> {
  await signIn(page);
  await page.goto('/settings/backup');
  await expect(page.getByRole('heading', { name: 'Backup', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: /Local folder/ }).click();
}

test('[e2e:backup-choose-subfolder] opens the browser, enters a subfolder, uses the folder and the destination shows the subfolder, with validation pending', async ({ page }) => {
  await openBackupScreen(page);
  const folder = page.locator('[data-slot="backup-folder"]');
  await expect(folder).toHaveText('Root folder');
  await expect(page.getByText(ROOT_LABEL, { exact: true })).toBeVisible();

  const rootRead = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/backup/folders') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Choose folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose folder' });
  await expect(dialog).toBeVisible();
  const root = await rootRead;
  expect(root.status()).toBe(200);
  expect(new URL(root.url()).search).toBe('');
  expect(root.headers()['cache-control']).toBe('no-store');
  const folders = dialog.getByRole('list', { name: 'Folders' }).getByRole('button');
  await expect(folders).toHaveText(['Google Drive', 'OneDrive']);

  const subRead = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/backup/folders') && response.url().includes('path='));
  await dialog.getByRole('button', { name: 'Google Drive' }).click();
  expect(new URL((await subRead).url()).searchParams.get('path')).toBe('Google Drive');
  await expect(dialog.getByRole('navigation', { name: 'Folder path' }).locator('[aria-current="page"]')).toHaveText('Google Drive');
  await expect(dialog.getByText('No subfolders')).toBeVisible();

  const saved = page.waitForResponse((response) => response.url().endsWith('/backup/destination') && response.request().method() === 'PUT');
  await dialog.getByRole('button', { name: 'Use this folder' }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ kind: 'folder', path: 'Google Drive' });
  expect(await response.json()).toMatchObject({ destination: { kind: 'folder', path: 'Google Drive', rootLabel: ROOT_LABEL } });

  await expect(dialog).toBeHidden();
  await expect(page.getByText('Destination saved', { exact: true })).toBeVisible();
  await expect(folder).toHaveText(`${ROOT_LABEL}/Google Drive`);
  await expect(page.getByRole('status').filter({ hasText: 'Validating…' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Warning reasons' })).toContainText("Access to the destination hasn't been validated yet");
});

test('[e2e:backup-new-subfolder] gives the name of a new subfolder, and the destination shows it, even without it existing on disk yet', async ({ page }) => {
  await openBackupScreen(page);
  await page.getByRole('button', { name: 'Choose folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose folder' });
  const trail = dialog.getByRole('navigation', { name: 'Folder path' });
  await expect(trail.locator('[aria-current="page"]')).toBeVisible();
  if ((await trail.getByRole('button').count()) > 0) await trail.getByRole('button').first().click();
  await expect(dialog.getByRole('list', { name: 'Folders' }).getByRole('button')).toHaveText(['Google Drive', 'OneDrive']);
  await dialog.getByRole('button', { name: 'OneDrive' }).click();
  await expect(dialog.getByRole('navigation', { name: 'Folder path' }).locator('[aria-current="page"]')).toHaveText('OneDrive');

  await dialog.getByLabel('New subfolder').fill('Backups 2026');
  await expect(dialog.getByText(`${ROOT_LABEL}/OneDrive/Backups 2026`)).toBeVisible();
  const saved = page.waitForResponse((response) => response.url().endsWith('/backup/destination') && response.request().method() === 'PUT');
  await dialog.getByRole('button', { name: 'Use this folder' }).click();
  const response = await saved;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ kind: 'folder', path: 'OneDrive/Backups 2026' });

  await expect(page.getByText('Destination saved', { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="backup-folder"]')).toHaveText(`${ROOT_LABEL}/OneDrive/Backups 2026`);
  await expect(page.getByRole('status').filter({ hasText: 'Validating…' })).toBeVisible();

  const missing = page.waitForResponse((response) => response.url().includes('/backup/folders?path=') && response.status() === 404);
  await page.getByRole('button', { name: 'Choose folder' }).click();
  await missing;
  await expect(dialog.getByRole('alert')).toContainText("This folder doesn't exist or hasn't been created yet");
  await dialog.getByRole('navigation', { name: 'Folder path' }).getByRole('button').first().click();
  await expect(dialog.getByRole('list', { name: 'Folders' }).getByRole('button')).toHaveText(['Google Drive', 'OneDrive']);
});
