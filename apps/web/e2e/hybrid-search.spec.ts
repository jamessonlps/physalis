import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Route } from '@playwright/test';

import { taskPanel } from './helpers.ts';
import { api, createArea, createDoc, createTask, listAt, signIn, textAt, token, workspaceOf } from './ai-and-search-kit.ts';

interface Material {
  readonly ws: string;
  readonly word: string;
  readonly taskTitle: string;
  readonly taskRef: string;
  readonly docTitle: string;
  readonly docRef: string;
  readonly listName: string;
}

async function seedMaterial(page: Page, prefix: string): Promise<Material> {
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, prefix);
  const word = `Finding${token('')}`;
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Task ${word}` });
  const doc = await createDoc(page, ws.id, { title: `Doc ${word}`, listId: area.listId, contentMd: `Doc text with the word ${word}.` });
  await expect
    .poll(async () => listAt(await api(page, 'GET', `/workspaces/${ws.id}/search?q=${word}&limit=20`), 'items').length, { timeout: 30_000, intervals: [500, 1000, 2000] })
    .toBe(2);
  return { ws: ws.id, word, taskTitle: task.title, taskRef: task.ref, docTitle: `Doc ${word}`, docRef: doc.ref, listName: area.listName };
}

function trackSearch(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => {
    if (/\/api\/workspaces\/[^/]+\/search(\?|\/)/.test(request.url())) urls.push(request.url());
  });
  return urls;
}

const SEARCH_ROUTE = '**/api/workspaces/*/search?*';

test('[e2e:search-tasks-and-docs] "Search" shows the task and the doc with the same word, and the doc’s title opens the doc', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const material = await seedMaterial(page, 'search');
  const urls = trackSearch(page);

  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Search/ }).click();
  await page.getByRole('searchbox', { name: 'Search tasks and docs' }).fill(material.word);
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results.getByText(/^2 results for/)).toContainText(material.word);
  await expect(results.getByRole('button', { name: material.taskTitle, exact: true })).toBeVisible();
  const docLink = results.getByRole('link', { name: material.docTitle, exact: true });
  await expect(docLink).toBeVisible();
  const docRow = results.locator('[data-slot="doc-search-row"]');
  await expect(docRow.getByText('Doc', { exact: true })).toBeAttached();
  await expect(docRow.getByText(material.docRef, { exact: true })).toBeVisible();
  await expect(docRow.getByText(material.listName, { exact: false })).toBeVisible();
  await expect(docRow.locator('mark').first()).toContainText(material.word, { ignoreCase: true });

  const search = urls.find((url) => url.includes(`q=${material.word}`));
  expect(search).toBeDefined();
  expect(new URL(search ?? '').searchParams.get('limit')).toBe('20');
  expect(new URL(search ?? '').searchParams.has('kind')).toBe(false);
  expect(urls.every((url) => new URL(url).pathname.endsWith('/search'))).toBe(true);

  await results.getByRole('button', { name: material.taskTitle, exact: true }).click();
  await expect(taskPanel(page).getByRole('heading', { name: material.taskTitle, level: 2 })).toBeVisible();
  await docLink.click();
  await expect(page).toHaveURL(new RegExp(`/docs/${material.docRef}$`));
  await expect(page.getByRole('heading', { name: material.docTitle, level: 1 })).toBeVisible();

  await page.goto(`/search?q=${material.docRef.toLowerCase()}`);
  await expect(page.getByRole('region', { name: 'Results' }).getByRole('link', { name: material.docTitle, exact: true })).toBeVisible();
  const byRef = await api(page, 'GET', `/workspaces/${material.ws}/search?q=${material.docRef.toLowerCase()}&limit=20`);
  expect(textAt(byRef, 'items', 0, 'ref')).toBe(material.docRef);
  expect(textAt(byRef, 'items', 0, 'kind')).toBe('doc');
});

test('[e2e:search-type-and-status] the "Type" filter, the status filter and the docs', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const material = await seedMaterial(page, 'type');
  const urls = trackSearch(page);
  const results = page.getByRole('region', { name: 'Results' });
  const taskRow = results.getByRole('button', { name: material.taskTitle, exact: true });
  const docRow = results.getByRole('link', { name: material.docTitle, exact: true });
  const kind = page.getByRole('combobox', { name: 'Result type' });

  await page.goto(`/search?q=${material.word}`);
  await expect(taskRow).toBeVisible();
  await expect(docRow).toBeVisible();

  await kind.click();
  await page.getByRole('option', { name: 'Docs only' }).click();
  await expect(page).toHaveURL(/type=docs/);
  await expect(page).toHaveURL(new RegExp(`q=${material.word}`));
  await expect(docRow).toBeVisible();
  await expect(taskRow).toBeHidden();
  expect(urls.some((url) => new URL(url).searchParams.get('kind') === 'doc')).toBe(true);
  await page.reload();
  await expect(kind).toContainText('Docs only');
  await expect(docRow).toBeVisible();
  await expect(taskRow).toBeHidden();

  await page.getByRole('button', { name: /^Status:/ }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Not started' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Docs have no status. With a status filter, only tasks show up.')).toBeVisible();
  await expect(page.getByText(`No results for "${material.word}"`)).toBeVisible();
  await expect(page.getByText('Docs have no status. Clear the status filter to see docs.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear filters' }).first()).toBeVisible();

  await kind.click();
  await page.getByRole('option', { name: 'Tasks only' }).click();
  await expect(page.getByText('Docs have no status. With a status filter, only tasks show up.')).toBeHidden();
  await expect(taskRow).toBeVisible();
  await expect(docRow).toBeHidden();
  await expect(page).toHaveURL(/type=tasks/);
  await expect(page).toHaveURL(/status=not-started/);
  const last = urls.map((url) => new URL(url).searchParams).findLast((params) => params.get('kind') === 'task' && params.get('statusGroup') === 'not_started');
  expect(last).toBeDefined();

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(kind).toContainText('Tasks and docs');
  await expect(taskRow).toBeVisible();
  await expect(docRow).toBeVisible();
  const params = new URL(page.url()).searchParams;
  expect([...params.keys()]).toEqual(['q']);
  expect(urls.every((url) => new URL(url).pathname.endsWith('/search'))).toBe(true);
});

test('[e2e:search-no-meaning] a search without the meaning layer warns, keeps the word-based results and the palette shows the status line', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const material = await seedMaterial(page, 'degraded');
  const results = page.getByRole('region', { name: 'Results' });
  const taskRow = results.getByRole('button', { name: material.taskTitle, exact: true });
  const docLink = results.getByRole('link', { name: material.docTitle, exact: true });
  const warning = page.getByRole('status').filter({ hasText: 'Search by meaning is unavailable' });

  await page.goto(`/search?q=${material.word}`);
  await expect(taskRow).toBeVisible();
  await expect(docLink).toBeVisible();
  await expect(page.getByText('Search by meaning is unavailable')).toHaveCount(0);

  const degrade = async (route: Route): Promise<void> => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    await route.fulfill({ response, json: { ...(typeof body === 'object' && body !== null ? body : {}), degraded: true } });
  };
  await page.route(SEARCH_ROUTE, degrade);
  try {
    await page.reload();
    await expect(warning).toBeVisible();
    await expect(page.getByText('Results come only from the words in the search and may be incomplete. Nothing was changed. Search again in a moment.')).toBeVisible();
    await expect(taskRow).toBeVisible();
    await expect(docLink).toBeVisible();
    await expect(warning.getByText(/provider|model|space|local/i)).toHaveCount(0);
    await taskRow.click();
    await expect(taskPanel(page).getByRole('heading', { name: material.taskTitle, level: 2 })).toBeVisible();
    await docLink.click();
    await expect(page).toHaveURL(new RegExp(`/docs/${material.docRef}$`));

    await page.goto('/');
    await page.getByRole('button', { name: 'Command palette' }).click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByPlaceholder('Search for a task, ref, list, or action').fill(material.word);
    const line = palette.getByRole('status').filter({ hasText: 'Search by meaning is unavailable right now. Only the words count.' });
    await expect(line).toBeVisible();
    await expect(palette.getByRole('group', { name: 'Tasks' })).toBeVisible();
    await expect(palette.getByRole('group', { name: 'Docs' })).toBeVisible();
    const order = await palette.evaluate((root) => {
      const mark = root.querySelector('[role="status"]');
      const actions = [...root.querySelectorAll('[cmdk-group]')].find((group) => group.textContent.startsWith('Actions'));
      const docs = [...root.querySelectorAll('[cmdk-group]')].find((group) => group.textContent.startsWith('Docs'));
      return mark !== null && actions !== undefined && docs !== undefined && Boolean(docs.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(mark.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    const first = palette.getByRole('option').first();
    await expect(first).toContainText(material.taskTitle);
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(taskPanel(page).getByRole('heading', { name: material.taskTitle, level: 2 })).toBeVisible();
  } finally {
    await page.unroute(SEARCH_ROUTE, degrade);
  }
});

test('[e2e:search-stale-cursor] a stale cursor restarts the search by itself and the other 422 keeps the earlier notice', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'cursor');
  const word = `Cursor${token('')}`;
  for (let index = 1; index <= 25; index += 1) {
    await createTask(page, ws.id, { listId: area.listId, title: `${word} ${String(index).padStart(2, '0')}` });
  }
  const results = page.getByRole('region', { name: 'Results' });
  const rows = results.getByRole('button', { name: new RegExp(`^${word} \\d+$`) });
  const more = results.getByRole('button', { name: 'Load more results' });
  const calls: boolean[] = [];
  let failure: { code: string; fired: boolean } = { code: 'cursor_stale', fired: false };
  const stale = async (route: Route): Promise<void> => {
    const hasCursor = new URL(route.request().url()).searchParams.has('cursor');
    calls.push(hasCursor);
    if (!hasCursor || failure.fired) {
      await route.continue();
      return;
    }
    failure = { ...failure, fired: true };
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'validation', message: 'x', traceId: randomUUID().replaceAll('-', ''), details: { issues: [{ path: ['cursor'], code: failure.code }] } } }),
    });
  };
  await page.route(SEARCH_ROUTE, stale);
  try {
    await page.goto(`/search?q=${word}`);
    await expect(rows).toHaveCount(20);
    await expect(more).toBeVisible();

    await more.click();
    const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Search restarted' });
    await expect(toast.getByText('Results changed while you were loading more, so the list went back to the start.')).toBeVisible();
    await expect(toast).toHaveCount(1);
    await expect(rows).toHaveCount(20);
    await expect(more).toBeVisible();
    await expect(page.getByText("The next results didn't load")).toHaveCount(0);
    const titles = await rows.allInnerTexts();
    expect(new Set(titles).size).toBe(20);
    expect(calls).toEqual([false, true, false]);

    failure = { code: 'cursor_query_mismatch', fired: false };
    await more.click();
    const callout = page.getByRole('alert').filter({ hasText: "The next results didn't load" });
    await expect(callout.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(rows).toHaveCount(20);
    expect(calls).toEqual([false, true, false, true]);
  } finally {
    await page.unroute(SEARCH_ROUTE, stale);
  }
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows).toHaveCount(25);
});

test('[e2e:palette-docs] the palette shows tasks and docs, opens the doc, does not put it in the recents and finds the doc by its lowercase ref', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const material = await seedMaterial(page, 'palette');
  await page.goto('/');
  const open = async () => {
    await page.getByRole('button', { name: 'Command palette' }).click();
    return page.getByRole('dialog', { name: 'Command palette' });
  };
  const placeholder = 'Search for a task, ref, list, or action';

  let palette = await open();
  await palette.getByPlaceholder(placeholder).fill(material.word);
  const tasks = palette.getByRole('group', { name: 'Tasks' });
  const docs = palette.getByRole('group', { name: 'Docs' });
  await expect(tasks.getByRole('option', { name: new RegExp(material.taskTitle) })).toContainText(material.taskRef);
  await expect(docs.getByRole('option', { name: new RegExp(material.docTitle) })).toContainText(material.docRef);
  await expect(docs.getByRole('option').first()).toContainText(material.listName);
  await expect(palette.getByRole('option', { name: new RegExp(`Search “${material.word}” in tasks and docs`) })).toBeVisible();

  const taskOptions = tasks.getByRole('option');
  await expect(taskOptions.first()).toHaveAttribute('aria-selected', 'true');
  const firstDoc = docs.getByRole('option').first();
  const taskCount = await taskOptions.count();
  for (let step = 0; step < taskCount; step += 1) await page.keyboard.press('ArrowDown');
  await expect(firstDoc).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/docs/${material.docRef}$`));
  await expect(page.getByRole('heading', { name: material.docTitle, level: 1 })).toBeVisible();

  palette = await open();
  await expect(palette.getByPlaceholder(placeholder)).toHaveValue('');
  await expect(palette.getByRole('option', { name: new RegExp(material.docTitle) })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  palette = await open();
  const answered = page.waitForResponse((response) => response.url().includes('/search?') && response.url().toLowerCase().includes(`q=${material.docRef.toLowerCase()}`));
  await palette.getByPlaceholder(placeholder).fill(material.docRef.toLowerCase());
  await answered;
  const found = palette.getByRole('group', { name: 'Docs' }).getByRole('option').first();
  await expect(found).toContainText(material.docRef);
  await expect(palette.getByRole('group', { name: 'Ref' })).toHaveCount(0);
  await expect(palette.getByRole('option').first()).toContainText(material.docRef);
  await expect(found).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/docs/${material.docRef}$`));

  await page.keyboard.press('ControlOrMeta+k');
  palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).toBeHidden();
});

test('[e2e:palette-enter-on-first-result] Enter, with results in the palette and without touching the highlight, opens the first result', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const material = await seedMaterial(page, 'palette-enter');
  await page.goto('/');
  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByPlaceholder('Search for a task, ref, list, or action').fill(material.word);
  await expect(palette.getByRole('option', { name: new RegExp(material.taskTitle) })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`task=${material.taskRef}`), { timeout: 5000 });
});
