import { DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import { expect, test } from '@playwright/test';

import { addTasks, fillCredentials, requireEnv, uniqueName } from '../e2e/helpers.ts';
import { EXPECTED_CSP, watchCsp } from './csp-watch.ts';

test('[prod:csp-in-browser] the interface through Caddy, with the strict CSP: signs in, opens the list, the palette and a dialog, creates a task, and no violation', async ({ page }) => {
  const violations = await watchCsp(page);
  const space = requireEnv('PROD_SPACE');
  const list = requireEnv('PROD_LIST');
  const existing = requireEnv('PROD_TASK');

  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  const headers = response?.headers() ?? {};
  expect(headers['content-security-policy']).toBe(EXPECTED_CSP);
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['permissions-policy']).toContain('camera=()');
  expect(headers['server']).toBeUndefined();

  await expect(page).toHaveURL(/\/sign-in/);
  await fillCredentials(page);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();

  const navigation = page.getByRole('complementary', { name: 'Navigation' });
  await expect(navigation.getByText(space, { exact: true })).toBeVisible();
  await navigation.getByRole('link', { name: list }).click();
  await expect(page.getByRole('heading', { name: list, level: 1 })).toBeVisible();
  await page.getByRole('navigation', { name: 'Views', exact: true }).getByRole('link', { name: 'List', exact: true }).click();
  await expect(page.getByRole('button', { name: existing, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByPlaceholder('Search for a task, ref, list, or action').fill(existing);
  await expect(palette.getByRole('option').filter({ has: page.getByText(existing, { exact: true }) })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  await navigation.getByRole('button', { name: `Actions for ${space}` }).click();
  await page.getByRole('menuitem', { name: 'New list' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'List name' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await addTasks(page, [uniqueName('Through the browser')]);

  await page.reload();
  await expect(page.getByRole('heading', { name: list, level: 1 })).toBeVisible();

  expect(violations).toEqual([]);
});

test('[prod:verify-csp-v1] through Caddy, the document editor with the WebSocket /collab, the /api/events stream and the PNG preview run without a CSP violation; the PDF comes out with the right headers', async ({ page }) => {
  const violations = await watchCsp(page);
  const docRef = requireEnv('PROD_DOC_REF');
  const docTitle = requireEnv('PROD_DOC_TITLE');
  const taskRef = requireEnv('PROD_TASK_REF');
  const pngName = requireEnv('PROD_PNG_NAME');
  const pdfContent = requireEnv('PROD_PDF_CONTENT');
  const events = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events', { timeout: 30_000 });
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));

  await page.goto('/');
  await expect(page).toHaveURL(/\/sign-in/);
  await fillCredentials(page);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();

  const stream = await events;
  expect(stream.status()).toBe(200);
  expect(stream.headers()['content-type']).toMatch(/^text\/event-stream/);

  await page.goto(`/docs/${docRef}`);
  const editor = page.getByRole('textbox', { name: docTitle, exact: true });
  await expect(editor).toContainText('Initial text of the proof.');
  const status = page.locator('[data-slot="doc-status"]');
  await expect(status).toHaveText(/^(Synced, saving…|Saved( at \d{1,2}:\d{2} [AP]M)?)$/);
  await editor.getByText('Initial text of the proof.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Written by the proof browser');
  await expect(editor).toContainText('Written by the proof browser');
  await expect(status).toHaveText(/^Saved( at \d{1,2}:\d{2}\s[AP]M)?$/, { timeout: 20_000 });
  const collab = sockets.map((url) => new URL(url)).find((url) => url.pathname === '/collab');
  expect(collab?.host).toBe(new URL(page.url()).host);
  expect(collab?.search).toBe(`?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`);

  await page.goto(`/tasks/${taskRef}`);
  await page.getByRole('button', { name: `Preview ${pngName}` }).last().click();
  const preview = page.getByRole('dialog', { name: pngName });
  const image = preview.getByRole('img', { name: `Preview of ${pngName}` });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => (element instanceof HTMLImageElement ? element.naturalWidth : 0))).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();

  const pdf = await page.request.get(pdfContent);
  expect(pdf.status()).toBe(200);
  const headers = pdf.headers();
  expect(headers['content-type']).toBe('application/pdf');
  expect(headers['content-disposition']).toMatch(/^inline; filename="proof-document\.pdf"/);
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['cache-control']).toBe('no-store');
  expect(headers['content-security-policy']).toBe(EXPECTED_CSP);

  expect(violations).toEqual([]);
});
