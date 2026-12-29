import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { signIn, taskPanel, uniqueName } from './helpers.ts';

declare global {
  interface Window {
    __xss?: unknown;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function textAt(body: unknown, ...path: string[]): string {
  let current: unknown = body;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  if (typeof current !== 'string') throw new Error(`the response does not carry ${path.join('.')}`);
  return current;
}

function itemsAt(value: unknown, key: string): unknown[] {
  if (!isRecord(value)) return [];
  const items: unknown = value[key];
  return Array.isArray(items) ? items.map((item: unknown) => item) : [];
}

function firstListId(hierarchy: unknown): string {
  for (const space of itemsAt(hierarchy, 'spaces')) {
    const lists = [...itemsAt(space, 'lists'), ...itemsAt(space, 'folders').flatMap((folder) => itemsAt(folder, 'lists'))];
    const [list] = lists;
    if (isRecord(list) && typeof list['id'] === 'string') return list['id'];
  }
  throw new Error('the hierarchy has no list');
}

async function createTaskWithDescription(page: Page, descriptionMd: string): Promise<{ title: string; ref: string }> {
  const origin = new URL(page.url()).origin;
  const workspaceId = textAt(await (await page.request.get('/api/me')).json(), 'workspaces', '0', 'id');
  const listId = firstListId(await (await page.request.get(`/api/workspaces/${workspaceId}/hierarchy`)).json());
  const title = uniqueName('Hostile Markdown');
  const response = await page.request.post(`/api/workspaces/${workspaceId}/tasks`, {
    data: { listId, title, descriptionMd },
    headers: { 'Idempotency-Key': randomUUID(), Origin: origin },
  });
  expect(response.status()).toBe(201);
  return { title, ref: textAt(await response.json(), 'ref') };
}

async function watchOutside(page: Page): Promise<{ external: string[]; dialogs: string[] }> {
  const appOrigin = new URL(page.url()).origin;
  const external: string[] = [];
  const dialogs: string[] = [];
  const isOutside = (url: string) => {
    const parsed = new URL(url);
    return parsed.protocol !== 'data:' && parsed.protocol !== 'blob:' && parsed.origin !== appOrigin;
  };
  page.on('request', (request) => {
    if (isOutside(request.url())) external.push(request.url());
  });
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await page.route((url) => isOutside(url.href), (route) => route.abort());
  return { external, dialogs };
}

async function openDescription(page: Page, task: { title: string; ref: string }): Promise<Locator> {
  await page.goto(`/?task=${task.ref}`);
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  const description = taskPanel(page).locator('[data-slot="markdown"]').first();
  await expect(description).toBeVisible();
  return description;
}

async function expectNoScriptRan(page: Page, watched: { external: string[]; dialogs: string[] }): Promise<void> {
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(watched.dialogs).toEqual([]);
  expect(watched.external).toEqual([]);
}

test('[e2e:markdown-no-html] raw HTML in the description becomes text: script, img with onerror, iframe and event attributes do not reach the DOM', async ({ page }) => {
  await signIn(page);
  const watched = await watchOutside(page);
  const task = await createTaskWithDescription(
    page,
    [
      'Before the HTML, with **bold**.',
      '',
      "<script>window.__xss = 'script'</script>",
      '',
      '<img src="https://example.com/x.png" onerror="window.__xss = \'img\'">',
      '',
      '<iframe src="https://example.com/frame"></iframe>',
      '',
      '<div onclick="window.__xss = \'div\'" onmouseover="window.__xss = \'hover\'">area with event</div>',
      '',
      '<svg onload="window.__xss = \'svg\'"><circle r="5"></circle></svg>',
      '',
      '<a href="javascript:window.__xss=\'a\'">link in HTML</a>',
      '',
      'After the HTML.',
    ].join('\n'),
  );

  const description = await openDescription(page, task);

  await expect(description.locator('strong')).toHaveText('bold');
  await expect(description).toContainText('After the HTML.');
  await expect(description.locator('script, img, iframe, svg, object, embed, form, input, style, link, meta')).toHaveCount(0);
  await expect(description.locator('[onerror], [onclick], [onmouseover], [onload]')).toHaveCount(0);
  await expect(description.locator('a')).toHaveCount(0);
  await expect(description).toContainText("<script>window.__xss = 'script'</script>");
  await description.getByText('area with event').hover();
  await description.getByText('area with event').click();
  await expectNoScriptRan(page, watched);
});

test('[e2e:markdown-safe-links] javascript:, vbscript: and data: links stay only as text; the external one opens in another tab with noopener and noreferrer', async ({ page }) => {
  await signIn(page);
  const watched = await watchOutside(page);
  const task = await createTaskWithDescription(
    page,
    [
      "[link javascript](javascript:window.__xss='js')",
      '',
      '[link vbscript](vbscript:msgbox(1))',
      '',
      '[link data](data:text/html;base64,PHNjcmlwdD53aW5kb3cuX194c3M9MTwvc2NyaXB0Pg==)',
      '',
      "[uppercase link](JaVaScRiPt:window.__xss='uppercase')",
      '',
      "<javascript:window.__xss='autolink'>",
      '',
      '[reference link][danger]',
      '',
      "[danger]: javascript:window.__xss='ref'",
      '',
      '[external link](https://example.com/page)',
    ].join('\n'),
  );

  const description = await openDescription(page, task);

  for (const name of ['link javascript', 'link vbscript', 'link data', 'uppercase link', 'reference link']) {
    await expect(description.getByText(name, { exact: true })).toBeVisible();
    await expect(description.getByRole('link', { name })).toHaveCount(0);
  }
  const links = description.getByRole('link');
  await expect(links).toHaveCount(1);
  const external = description.getByRole('link', { name: 'external link' });
  await expect(external).toHaveAttribute('href', 'https://example.com/page');
  await expect(external).toHaveAttribute('target', '_blank');
  const rel = (await external.getAttribute('rel')) ?? '';
  expect(rel.split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);
  const pagesBefore = page.context().pages().length;
  for (const name of ['link javascript', 'link vbscript', 'link data', 'uppercase link', 'reference link']) await description.getByText(name, { exact: true }).click();
  expect(page.context().pages()).toHaveLength(pagesBefore);
  await expectNoScriptRan(page, watched);
});

test('[e2e:markdown-external-image] an image from an external URL does not load: it becomes the text [image: …], with no request going out', async ({ page }) => {
  await signIn(page);
  const watched = await watchOutside(page);
  const task = await createTaskWithDescription(
    page,
    [
      'Image with tracking:',
      '',
      '![external logo](https://example.com/tracking.png)',
      '',
      '![tracking pixel](http://example.com/pixel.gif "Title")',
      '',
      '[![image inside link](https://example.com/inside.png)](https://example.com/destination)',
      '',
      '![data image](data:image/png;base64,iVBORw0KGgo=)',
    ].join('\n'),
  );

  const description = await openDescription(page, task);

  await expect(description.locator('img, picture, source, image')).toHaveCount(0);
  for (const alt of ['external logo', 'tracking pixel', 'image inside link', 'data image']) await expect(description.getByText(`[image: ${alt}]`)).toBeVisible();
  await description.getByText('[image: data image]').scrollIntoViewIfNeeded();
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await expectNoScriptRan(page, watched);
});
