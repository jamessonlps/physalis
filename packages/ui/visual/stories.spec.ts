import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { test as base, expect, type Page, type Request } from '@playwright/test';

const STATIC_DIR = path.resolve(import.meta.dirname, '..', process.env['VISUAL_STATIC_DIR'] ?? 'storybook-static');
const ONLY_FILE = process.env['VISUAL_ONLY'];
const REFERENCES_DIR = path.resolve(import.meta.dirname, 'references');

const DESKTOP = { width: 1280, height: 800 };
const MOBILE = { width: 390, height: 844 };

const THEMES = [
  { suffix: 'light', global: 'light', scheme: 'light' },
  { suffix: 'dark', global: 'dark', scheme: 'dark' },
] as const;

interface StoryEntry {
  id: string;
  tags: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readStories(): StoryEntry[] {
  const indexFile = path.join(STATIC_DIR, 'index.json');
  if (!existsSync(indexFile)) throw new Error(`Static Storybook missing: ${indexFile}`);
  const index: unknown = JSON.parse(readFileSync(indexFile, 'utf8'));
  const entries = isRecord(index) && isRecord(index['entries']) ? Object.values(index['entries']) : [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry) || entry['type'] !== 'story' || typeof entry['id'] !== 'string') return [];
    const tags = Array.isArray(entry['tags']) ? entry['tags'].filter((tag) => typeof tag === 'string') : [];
    return [{ id: entry['id'], tags }];
  });
}

function referenceName(id: string, suffix: string): string {
  return `${id}--${suffix}.png`;
}

function readOnly(): Set<string> | null {
  if (ONLY_FILE === undefined) return null;
  const ids: unknown = JSON.parse(readFileSync(ONLY_FILE, 'utf8'));
  return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
}

const only = readOnly();
const stories = readStories().filter((story) => only === null || only.has(story.id));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const test = base.extend<object, { storyPage: Page }>({
  storyPage: [
    async ({ browser }, use, workerInfo) => {
      const server = createServer((request, response) => {
        const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
        const file = path.join(STATIC_DIR, pathname.replace(/^\/+/, '') || 'index.html');
        if (!file.startsWith(STATIC_DIR) || !existsSync(file) || !statSync(file).isFile()) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, {
          'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
          'cache-control': 'max-age=86400',
        });
        response.end(readFileSync(file));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address: AddressInfo | string | null = server.address();
      if (address === null || typeof address === 'string') throw new Error('Storybook server without a port');
      const { locale, timezoneId, deviceScaleFactor } = workerInfo.project.use;
      const context = await browser.newContext({
        baseURL: `http://127.0.0.1:${String(address.port)}`,
        reducedMotion: 'reduce',
        ...(locale === undefined ? {} : { locale }),
        ...(timezoneId === undefined ? {} : { timezoneId }),
        ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
      });
      const page = await context.newPage();
      trackRequests(page);
      await use(page);
      await context.close();
      await new Promise((resolve) => server.close(resolve));
    },
    { scope: 'worker' },
  ],
});

async function openStory(page: Page, id: string, theme: (typeof THEMES)[number]) {
  await page.emulateMedia({ colorScheme: theme.scheme, reducedMotion: 'reduce' });
  await page.goto(`/iframe.html?id=${encodeURIComponent(id)}&viewMode=story&globals=theme:${theme.global}`);
  await page.waitForFunction(
    () => document.body.classList.contains('sb-show-main') || document.body.classList.contains('sb-show-errordisplay'),
  );
  const failed = await page.evaluate(() => document.body.classList.contains('sb-show-errordisplay'));
  expect(failed, `a story ${id} ended in error`).toBe(false);
  await page.waitForFunction((dark) => document.documentElement.classList.contains('dark') === dark, theme.scheme === 'dark');
  await page.evaluate(async () => {
    await document.fonts.load('400 1em "Atkinson Hyperlegible Next Variable"');
    await document.fonts.load('700 1em "Atkinson Hyperlegible Next Variable"');
    await document.fonts.load('400 1em "Atkinson Hyperlegible Mono Variable"');
    await document.fonts.ready;
  });
  await settle(page);
}

const pending = new WeakMap<Page, Set<Request>>();

function trackRequests(page: Page) {
  const requests = new Set<Request>();
  pending.set(page, requests);
  page.on('request', (request) => requests.add(request));
  page.on('requestfinished', (request) => requests.delete(request));
  page.on('requestfailed', (request) => requests.delete(request));
}

const QUIET_MS = 100;
const QUIET_BUSY_MS = 500;

async function settle(page: Page) {
  let quietSince = Date.now();
  await expect
    .poll(
      async () => {
        const busy = await page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              requestAnimationFrame(() => requestAnimationFrame(() => { resolve(document.querySelector('[aria-busy="true"]') !== null); }));
            }),
        );
        if ((pending.get(page)?.size ?? 0) > 0) quietSince = Date.now();
        return Date.now() - quietSince >= (busy ? QUIET_BUSY_MS : QUIET_MS);
      },
      { message: 'the story is still loading its parts', intervals: [25], timeout: 15_000 },
    )
    .toBe(true);
}

for (const story of stories) {
  for (const theme of THEMES) {
    test(`${story.id} (${theme.suffix})`, async ({ storyPage: page }) => {
      await page.setViewportSize(story.tags.includes('mobile') ? MOBILE : DESKTOP);
      await openStory(page, story.id, theme);
      await expect(page).toHaveScreenshot(referenceName(story.id, theme.suffix), { fullPage: true });
    });
  }
}

test('each reference matches a story', () => {
  test.skip(only !== null, 'visual:diff compares only part of the stories');
  expect(stories.length, 'no story in the index').toBeGreaterThan(0);
  const wanted = new Set(stories.flatMap((story) => THEMES.map((theme) => referenceName(story.id, theme.suffix))));
  const files = existsSync(REFERENCES_DIR) ? readdirSync(REFERENCES_DIR).filter((file) => file.endsWith('.png')) : [];
  const orphans = files.filter((file) => !wanted.has(file));
  if (test.info().config.updateSnapshots !== 'none' && test.info().config.updateSnapshots !== 'missing') {
    for (const file of orphans) unlinkSync(path.join(REFERENCES_DIR, file));
    return;
  }
  expect(orphans, 'references without a story: run pnpm run test:visual:update').toEqual([]);
});
