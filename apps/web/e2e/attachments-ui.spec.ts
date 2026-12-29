import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import {
  Api,
  createDoc,
  createListWithTask,
  docEditor,
  expectSaved,
  listAt,
  openDocEditor,
  textAt,
  typeAtEnd,
  signIn,
} from './docs-and-agents-helpers.ts';
import { taskPanel, uniqueName } from './helpers.ts';

const MIB = 1024 * 1024;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const UPLOAD_URL = /\/api\/workspaces\/[^/]+\/files\?name=/;

interface Sample {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function pdfSample(name: string): Sample {
  return { name, mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(2 * MIB - 9)]) };
}

function textSample(name: string): Sample {
  return { name, mimeType: 'text/plain', buffer: Buffer.from(`text ${uniqueName('attachment')}\n`) };
}

function pngSample(name: string): Sample {
  return { name, mimeType: 'image/png', buffer: PNG };
}

function rows(scope: Page | Locator): Locator {
  return scope.locator('[data-slot="attachment"]');
}

async function attachedNames(api: Api, ownerId: string): Promise<string[]> {
  const reply = await api.get(await api.ws(`/items/${ownerId}/attachments`));
  return listAt(reply.body, 'items').map((item) => textAt(item, 'file', 'name'));
}

test('[e2e:attachment-upload-download] uploads three files through the task panel with progress, downloads the same bytes, opens the PDF in another tab and removes with confirmation', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const { task } = await createListWithTask(api, 'attachments ui');
  const png = pngSample('photo.png');
  const txt = textSample('notes.txt');
  const pdf = pdfSample('statement.pdf');
  const samples = [png, txt, pdf];

  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(UPLOAD_URL, async (route) => {
    if (route.request().url().includes(`name=${pdf.name}`)) await gate;
    await route.continue();
  });
  await page.goto(`/tasks/${task.ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await panel.locator('input[type="file"]').setInputFiles(samples);
  const pdfRow = rows(panel).filter({ hasText: pdf.name });
  await expect(pdfRow.getByRole('progressbar', { name: `Uploading ${pdf.name}` })).toBeVisible();
  await expect(pdfRow).toContainText('Uploading 2 MB');
  await expect(rows(panel)).toHaveCount(3);
  for (const sample of samples) await expect(rows(panel).filter({ hasText: sample.name })).toHaveCount(1);

  release();
  await expect(panel.locator('[data-slot="attachment"][data-status="ready"]')).toHaveCount(3);
  await expect(panel.getByRole('progressbar')).toHaveCount(0);
  await expect(rows(panel).filter({ hasText: 'You' })).toHaveCount(3);
  await expect(pdfRow.getByText('PDF', { exact: true }).first()).toBeVisible();
  await expect(rows(panel).filter({ hasText: png.name }).locator('img')).toBeVisible();
  const orderedNames = await attachedNames(api, task.id);
  expect(orderedNames.sort()).toEqual(samples.map((sample) => sample.name).sort());

  const fileIds = new Map<string, string>();
  for (const sample of samples) {
    const link = panel.getByRole('link', { name: `Download ${sample.name}` });
    const href = await link.getAttribute('href');
    expect(href).toMatch(/\/api\/workspaces\/[^/]+\/files\/[0-9a-f-]{36}\/content$/);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe(sample.name);
    expect(sha256(await readFile(await download.path()))).toBe(sha256(sample.buffer));
    const content = await page.request.get(href ?? '');
    expect(content.status()).toBe(200);
    const headers = content.headers();
    expect(headers['content-disposition']).toMatch(sample.mimeType === 'text/plain' ? /^attachment/ : /^inline/);
    expect(headers['x-content-type-options']).toBe('nosniff');
    if (sample === pdf) expect(headers['content-type']).toBe('application/pdf');
    fileIds.set(sample.name, /files\/([0-9a-f-]{36})\/content/.exec(href ?? '')?.[1] ?? '');
  }

  const pdfLink = panel.getByRole('link', { name: `Open ${pdf.name} in a new tab` });
  await expect(pdfLink).toHaveAttribute('target', '_blank');
  const pdfId = fileIds.get(pdf.name) ?? '';
  const opened = page.context().waitForEvent('request', (request) => request.isNavigationRequest() && request.url().endsWith(`/files/${pdfId}/content`));
  await pdfLink.click();
  const tabResponse = await (await opened).response();
  expect(tabResponse?.status()).toBe(200);
  expect(tabResponse?.headers()['content-type']).toBe('application/pdf');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await rows(panel).filter({ hasText: png.name }).getByRole('button', { name: `Preview ${png.name}` }).last().click();
  const preview = page.getByRole('dialog', { name: png.name });
  await expect(preview.getByRole('img', { name: `Preview of ${png.name}` })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(preview).toBeHidden();
  for (const other of page.context().pages()) if (other !== page) await other.close();

  const before = await rows(panel).allInnerTexts();
  await page.reload();
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await expect(rows(taskPanel(page))).toHaveCount(3);
  const after = await rows(taskPanel(page)).allInnerTexts();
  expect(after.map((text) => text.split('\n')[0])).toEqual(before.map((text) => text.split('\n')[0]));

  const reloaded = taskPanel(page);
  await reloaded.getByRole('tab', { name: 'Activity' }).click();
  for (const sample of samples) await expect(reloaded.getByText(`You attached: ${sample.name}`, { exact: true })).toBeVisible();

  await reloaded.getByRole('tab', { name: 'All' }).click();
  await reloaded.getByRole('button', { name: `Remove ${txt.name}` }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(`Remove ${txt.name}?`);
  await expect(confirm).toContainText("The file is removed from this page and can't be recovered later.");
  await confirm.getByRole('button', { name: 'Remove attachment' }).click();
  await expect(page.getByText('Attachment removed', { exact: true })).toBeVisible();
  await expect(rows(reloaded)).toHaveCount(2);
  await expect(rows(reloaded).filter({ hasText: txt.name })).toHaveCount(0);
  await reloaded.getByRole('tab', { name: 'Activity' }).click();
  await expect(reloaded.getByText(`You removed the attachment: ${txt.name}`, { exact: true })).toBeVisible();
  expect((await attachedNames(api, task.id)).sort()).toEqual([png.name, pdf.name].sort());
  expect((await page.request.get(`/api/workspaces/${await api.workspaceId()}/files/${fileIds.get(txt.name) ?? ''}/content`)).status()).toBe(404);
});

test('[e2e:attachment-failure-and-retry] shows the per-file failure with "Try again", the storage 503, refuses a file above 25 MB in the drop zone and cancels an upload in progress', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const { task } = await createListWithTask(api, 'attachments failure');
  const a = textSample('a.txt');
  const b = textSample('b.txt');
  const c = textSample('c.txt');
  const big = { name: 'large.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(26 * MIB) };

  let mode: 'abort' | 'unavailable' | 'hold' | 'pass' = 'abort';
  const attempts: string[] = [];
  let held: Route | undefined;
  await page.route(UPLOAD_URL, async (route) => {
    attempts.push(new URL(route.request().url()).searchParams.get('name') ?? '');
    if (mode === 'abort') await route.abort('failed');
    else if (mode === 'unavailable') {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'storage_unavailable', message: 'x', traceId: 'a'.repeat(32) } }),
      });
    } else if (mode === 'hold') held = route;
    else await route.continue();
  });
  const aborted: string[] = [];
  page.on('requestfailed', (request) => {
    if (UPLOAD_URL.test(request.url())) aborted.push(new URL(request.url()).searchParams.get('name') ?? '');
  });
  await page.goto(`/tasks/${task.ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  const input = panel.locator('input[type="file"]');

  await input.setInputFiles(a);
  const rowA = rows(panel).filter({ hasText: a.name });
  await expect(rowA).toContainText("The connection dropped during the upload. The file wasn't attached.");
  await expect(rowA.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(await attachedNames(api, task.id)).toEqual([]);

  mode = 'pass';
  await rowA.getByRole('button', { name: 'Try again' }).click();
  await expect(panel.locator('[data-slot="attachment"][data-status="ready"]').filter({ hasText: a.name })).toBeVisible();
  expect(await attachedNames(api, task.id)).toEqual([a.name]);

  mode = 'unavailable';
  await input.setInputFiles(b);
  const rowB = rows(panel).filter({ hasText: b.name });
  await expect(rowB).toContainText("File storage isn't available right now. The file wasn't attached.");
  expect(await attachedNames(api, task.id)).toEqual([a.name]);

  mode = 'pass';
  const attemptsBefore = attempts.length;
  await input.setInputFiles(big);
  await expect(panel.getByText('large.bin is larger than 25 MB.')).toBeVisible();
  await expect(panel.getByText("That file wasn't attached.")).toBeVisible();
  expect(attempts.slice(attemptsBefore)).not.toContain(big.name);
  await expect(rows(panel).filter({ hasText: big.name })).toHaveCount(0);

  mode = 'hold';
  await input.setInputFiles(c);
  const rowC = rows(panel).filter({ hasText: c.name });
  await expect(rowC.getByRole('progressbar', { name: `Uploading ${c.name}` })).toBeVisible();
  await expect.poll(() => held !== undefined).toBe(true);
  await rowC.getByRole('button', { name: `Cancel the upload of ${c.name}` }).click();
  await expect(rowC).toHaveCount(0);
  await expect.poll(() => aborted.includes(c.name)).toBe(true);
  await expect(panel.getByText('The upload failed.')).toHaveCount(0);
  expect(await attachedNames(api, task.id)).toEqual([a.name]);
  await held?.abort().catch(() => undefined);
});

test('[e2e:attachment-no-doc] attaches a PNG to a doc with the editor open: it appears, persists on reload, does not touch the text and goes away on removal', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Doc with attachment'), contentMd: 'Doc text.' });
  const png = pngSample('image.png');

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await typeAtEnd(page, editor, 'Written before the attachment');
  await expectSaved(page);
  const paragraphs = await editor.locator('p').allInnerTexts();
  await page.locator('input[type="file"]').setInputFiles(png);
  const row = rows(page).filter({ hasText: png.name });
  await expect(row).toHaveAttribute('data-status', 'ready');
  await expect(row.locator('img')).toBeVisible();

  await page.reload();
  const reloaded = docEditor(page, doc.title);
  await expect(reloaded).toContainText('Written before the attachment');
  await expect(rows(page).filter({ hasText: png.name })).toHaveAttribute('data-status', 'ready');
  expect(await reloaded.locator('p').allInnerTexts()).toEqual(paragraphs);
  await expectSaved(page);
  expect(await attachedNames(api, doc.id)).toEqual([png.name]);

  await rows(page).filter({ hasText: png.name }).getByRole('button', { name: `Remove ${png.name}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove attachment' }).click();
  await expect(page.getByText('Attachment removed', { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  expect(await attachedNames(api, doc.id)).toEqual([]);
});
