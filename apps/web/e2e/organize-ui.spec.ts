import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import { signIn, taskPanel, uniqueName } from './helpers.ts';
import {
  archivedTotal,
  archiveTasksApi,
  createListApi,
  createManyTasks,
  call,
  createTaskApi,
  getResponse,
  listAt,
  textAt,
  openApi,
  openTaskPanel,
  panelAction,
  postResponse,
  readTask,
  requestBody,
  taskRow,
  type Api,
} from './organize-api.ts';

function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

async function holdRoute(page: Page, match: (url: URL) => boolean, held: { readonly wait: Promise<void> }): Promise<() => Promise<void>> {
  const handler = async (route: Route): Promise<void> => {
    await held.wait;
    await route.continue();
  };
  await page.route(match, handler);
  return () => page.unroute(match, handler);
}

function watchGets(page: Page, suffix: string): URL[] {
  const seen: URL[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith(suffix)) seen.push(url);
  });
  return seen;
}

function archivedRows(page: Page): Locator {
  return page.locator('[data-slot="archived-row"]');
}

test('[e2e:archived-load-more] the screen requests only the first page of 100; clicking "Load more archived tasks" requests the second, and the search restarts at the first', async ({ page }) => {
  test.setTimeout(240_000);
  const run = uniqueName('maisarq');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const tasks = await createManyTasks(api, list.id, run, 105);
  await archiveTasksApi(api, tasks);
  const total = await archivedTotal(api);
  expect(total).toBeGreaterThanOrEqual(105);

  const requests = watchGets(page, '/archived-tasks');
  const rows = archivedRows(page);
  const loadMore = page.getByRole('button', { name: 'Load more archived tasks' });

  const first = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.request().method() === 'GET');
  await page.goto('/archived');
  expect((await first).status()).toBe(200);
  await expect(page.getByText(`${String(total)} archived tasks`, { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(100);
  await expect(loadMore).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('limit')).toBe('100');
  expect(requests[0]?.searchParams.has('cursor')).toBe(false);

  const held = gate();
  await holdRoute(page, (url) => url.pathname.endsWith('/archived-tasks') && url.searchParams.has('cursor'), held);
  const second = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes('cursor='));
  await loadMore.click();
  await expect(page.getByRole('button', { name: 'Loading' })).toBeVisible();
  held.open();
  expect((await second).status()).toBe(200);
  const withCursor = requests.filter((url) => url.searchParams.has('cursor'));
  expect(withCursor).toHaveLength(1);
  expect(withCursor[0]?.searchParams.get('limit')).toBe('100');
  await expect(rows).toHaveCount(Math.min(total, 200));
  if (total <= 200) await expect(loadMore).toHaveCount(0);
  await expect(page.getByText(`${String(total)} archived tasks`, { exact: true })).toBeVisible();

  const search = page.getByRole('textbox', { name: 'Search archived tasks' });
  const byPrefix = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes('q='));
  await search.fill(`  ${run}  `);
  expect((await byPrefix).status()).toBe(200);
  await expect(rows).toHaveCount(100);
  await expect(loadMore).toBeVisible();
  const searches = requests.filter((url) => url.searchParams.has('q'));
  expect(searches).toHaveLength(1);
  expect(searches[0]?.searchParams.get('q')).toBe(run);
  expect(searches[0]?.searchParams.has('cursor')).toBe(false);
  await expect(page.getByText(`${String(total)} archived tasks`, { exact: true })).toBeVisible();

  const target = tasks[7];
  if (target === undefined) throw new Error('task 8 missing');
  const heldRef = gate();
  const releaseRef = await holdRoute(page, (url) => url.pathname.endsWith('/archived-tasks') && url.searchParams.get('q') === target.ref, heldRef);
  const byRef = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes(`q=${target.ref}`));
  await search.fill(target.ref);
  await expect.poll(() => requests.some((url) => url.searchParams.get('q') === target.ref)).toBe(true);
  await expect(rows).toHaveCount(100);
  await expect(page.getByText('No archived tasks match this text', { exact: true })).toHaveCount(0);
  heldRef.open();
  expect((await byRef).status()).toBe(200);
  await releaseRef();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(target.title);
  await expect(loadMore).toHaveCount(0);
  expect(requests.filter((url) => url.searchParams.has('q') && url.searchParams.has('cursor'))).toHaveLength(0);
});

test('[e2e:reparent-search-and-more] the make-subtask dialog searches on the server, loads more and keeps the choice when the search changes', async ({ page }) => {
  test.setTimeout(240_000);
  const run = uniqueName('repbusca');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const many = await createManyTasks(api, list.id, run, 60);
  const target = await createTaskApi(api, list.id, `${run} target`);
  const hidden = await createTaskApi(api, list.id, `${run} hidden`);
  expect(many).toHaveLength(60);
  const requests = watchGets(page, `/lists/${list.id}/tasks`);

  await openTaskPanel(page, list.id, target);
  requests.length = 0;
  await panelAction(page, 'Make subtask of…');
  const dialog = page.getByRole('dialog', { name: `Make ${target.ref} a subtask of…` });
  const options = dialog.getByRole('option');
  await expect(options).toHaveCount(50);
  await expect(dialog.getByRole('option', { name: new RegExp(`^${target.ref}`) })).toHaveCount(0);
  const loadMore = dialog.getByRole('button', { name: 'Load more tasks' });
  await expect(loadMore).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('limit')).toBe('50');
  expect(requests[0]?.searchParams.has('q')).toBe(false);
  expect(requests[0]?.searchParams.has('cursor')).toBe(false);

  const heldPage = gate();
  await holdRoute(page, (url) => url.pathname.endsWith(`/lists/${list.id}/tasks`) && url.searchParams.has('cursor'), heldPage);
  const secondPage = page.waitForResponse((response) => response.url().includes(`/lists/${list.id}/tasks`) && response.url().includes('cursor='));
  await loadMore.click();
  await expect(dialog.getByRole('button', { name: 'Loading' })).toBeVisible();
  heldPage.open();
  expect((await secondPage).status()).toBe(200);
  await expect(options).toHaveCount(61);
  await expect(loadMore).toHaveCount(0);
  expect(requests.filter((url) => url.searchParams.has('cursor'))).toHaveLength(1);
  await expect(options.last()).toContainText(`${run} hidden`);
  const apiOrder = [...listAt(await call(api, 'GET', `/lists/${list.id}/tasks?limit=100&showClosed=true&sort=manual`), 'items')].map((item) => textAt(item, 'ref')).filter((ref) => ref !== target.ref);
  expect((await options.allTextContents()).map((text) => /^TASK-\d+/.exec(text)?.[0])).toEqual(apiOrder);

  const heldSearch = gate();
  const releaseSearch = await holdRoute(page, (url) => url.pathname.endsWith(`/lists/${list.id}/tasks`) && url.searchParams.has('q'), heldSearch);
  const search = dialog.getByPlaceholder('Search by ref or title');
  const searched = getResponse(page, `/lists/${list.id}/tasks`, { q: `${run} hidden` });
  await search.fill(` ${run} hidden `);
  await expect.poll(() => requests.filter((url) => url.searchParams.has('q')).length).toBe(1);
  expect(requests.filter((url) => url.searchParams.has('q'))[0]?.searchParams.get('q')).toBe(`${run} hidden`);
  expect(requests.filter((url) => url.searchParams.has('q'))[0]?.searchParams.has('cursor')).toBe(false);
  await expect(dialog.getByText('No task with that name in this list.')).toHaveCount(0);
  await expect(options).toHaveCount(61);
  heldSearch.open();
  expect((await searched).status()).toBe(200);
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText(hidden.ref);
  await releaseSearch();

  await options.first().click();
  await expect(dialog.getByText(`${target.ref} becomes a subtask of ${hidden.ref}.`)).toBeVisible();
  const byNumber = getResponse(page, `/lists/${list.id}/tasks`, { q: `${run} 001` });
  await search.fill(`${run} 001`);
  expect((await byNumber).status()).toBe(200);
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText(`${run} 001`);
  await expect(dialog.getByText(`${target.ref} becomes a subtask of ${hidden.ref}.`)).toBeVisible();
  await search.fill('zzzz-no-result');
  await expect(dialog.getByText('No task with that name in this list.')).toBeVisible();
  await expect(dialog.getByText(`${target.ref} becomes a subtask of ${hidden.ref}.`)).toBeVisible();

  await search.fill('');
  await expect(options.first()).toBeVisible();
  const revision = (await readTask(api, target.id)).revision;
  const attached = postResponse(page, '/parent');
  await dialog.getByRole('button', { name: 'Make subtask' }).click();
  const attachedResponse = await attached;
  expect(attachedResponse.status()).toBe(200);
  expect(requestBody(attachedResponse)).toEqual({ expectedRevision: revision, parentTaskId: hidden.id });
  await expect(page.getByText(`${target.ref} became a subtask of ${hidden.ref}`, { exact: true })).toBeVisible();
  expect((await readTask(api, target.id)).parentTaskId).toBe(hidden.id);
  await expect(taskRow(page, target.title)).toHaveCount(0);
  await openTaskPanel(page, list.id, hidden);
  await expect(taskPanel(page).getByText(target.title, { exact: true })).toBeVisible();
  await panelAction(page, 'Make subtask of…');
  await expect(page.getByRole('dialog', { name: `Make ${hidden.ref} a subtask of…` }).getByPlaceholder('Search by ref or title')).toHaveValue('');
});

async function openLinkPicker(page: Page): Promise<Locator> {
  await taskPanel(page).getByRole('button', { name: 'Add link' }).click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search by title or ref') });
  await expect(picker).toBeVisible();
  return picker;
}

async function candidateCount(api: Api, taskRef: string): Promise<number> {
  const response = await api.page.request.get(`/api/workspaces/${api.workspaceId}/tasks/${taskRef}/link-candidates?limit=500`);
  expect(response.status()).toBe(200);
  const body: unknown = await response.json();
  return listAt(body, 'items').length;
}

test('[e2e:link-server-search] the link picker searches on the server, warns "There are more tasks" and links the three relations', async ({ page }) => {
  test.setTimeout(240_000);
  const run = uniqueName('ligbusca');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const old1 = await createTaskApi(api, list.id, `${run} old 1`);
  const old2 = await createTaskApi(api, list.id, `${run} old 2`);
  const old3 = await createTaskApi(api, list.id, `${run} old 3`);
  await createManyTasks(api, list.id, `${run} recent`, 105);
  const subject = await createTaskApi(api, list.id, `${run} subject`);
  expect(await candidateCount(api, subject.ref)).toBeGreaterThanOrEqual(100);
  const requests = watchGets(page, `/tasks/${subject.ref}/link-candidates`);

  await openTaskPanel(page, list.id, subject);
  const picker = await openLinkPicker(page);
  const options = picker.getByRole('option');
  await expect(options).toHaveCount(100);
  await expect(picker.getByText('There are more tasks. Type to narrow the search.', { exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(options.filter({ hasText: subject.title })).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('limit')).toBe('100');
  expect(requests[0]?.searchParams.has('q')).toBe(false);

  const held = gate();
  const releaseQuery = await holdRoute(page, (url) => url.pathname.endsWith(`/tasks/${subject.ref}/link-candidates`) && url.searchParams.has('q'), held);
  const searched = getResponse(page, '/link-candidates', { q: `${run} old` });
  await picker.getByPlaceholder('Search by title or ref').fill(` ${run} old `);
  await expect(picker.getByRole('status').filter({ hasText: 'Loading tasks' })).toBeVisible();
  await expect(picker.getByText('No task with that title or ref.')).toHaveCount(0);
  held.open();
  expect((await searched).status()).toBe(200);
  await expect(options).toHaveCount(3);
  await expect(picker.getByText('There are more tasks. Type to narrow the search.')).toHaveCount(0);
  const withQuery = requests.filter((url) => url.searchParams.has('q'));
  expect(withQuery).toHaveLength(1);
  expect(withQuery[0]?.searchParams.get('q')).toBe(`${run} old`);
  await releaseQuery();

  const relations: readonly { readonly label: string; readonly task: { readonly ref: string; readonly title: string }; readonly group: string }[] = [
    { label: 'Blocked by', task: old1, group: 'Blocked by, 1 task' },
    { label: 'Blocks', task: old2, group: 'Blocks, 1 task' },
    { label: 'Related to', task: old3, group: 'Related to, 1 task' },
  ];
  const unfilteredCount = () => requests.filter((url) => !url.searchParams.has('q')).length;
  let unfilteredBeforeLink = unfilteredCount();
  await options.filter({ hasText: old1.title }).click();
  await expect(page.getByText('Link created', { exact: true })).toBeVisible();
  await expect(page.getByText(old1.ref, { exact: true }).first()).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(taskPanel(page).getByRole('region', { name: relations[0]?.group ?? '' })).toContainText(old1.title);
  for (const relation of relations.slice(1)) {
    const next = await openLinkPicker(page);
    await expect(next.getByPlaceholder('Search by title or ref')).toHaveValue('');
    await expect.poll(unfilteredCount).toBeGreaterThan(unfilteredBeforeLink);
    expect(requests.filter((url) => !url.searchParams.has('q')).at(-1)?.searchParams.get('limit')).toBe('100');
    await next.getByRole('radio', { name: relation.label }).click();
    const found = getResponse(page, '/link-candidates', { q: `${run} old` });
    await next.getByPlaceholder('Search by title or ref').fill(`${run} old`);
    expect((await found).status()).toBe(200);
    if (relation.task === old2) {
      const linkedOne = next.getByRole('option').filter({ hasText: old1.title });
      await expect(linkedOne).toHaveAttribute('aria-disabled', 'true');
      await expect(linkedOne).toContainText('That task is already linked the other way around');
    }
    unfilteredBeforeLink = unfilteredCount();
    await next.getByRole('option').filter({ hasText: relation.task.title }).click();
    await expect(next).toHaveCount(0);
    await expect(taskPanel(page).getByRole('region', { name: relation.group })).toContainText(relation.task.title);
  }
  const links: unknown = await (await page.request.get(`/api/workspaces/${api.workspaceId}/tasks/${subject.ref}/links`)).json();
  expect(listAt(links, 'items')).toHaveLength(3);
});

test('[e2e:archived-in-sidebar] the "Archived" link exists, opens the screen and is marked as the current page', async ({ page }) => {
  await signIn(page);
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  const link = sidebar.getByRole('link', { name: /^Archived/ });
  await expect(link).toBeVisible();
  await expect(sidebar.getByRole('link', { name: /^Approvals/ })).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/archived$/);
  await expect(link).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Archived', level: 1 })).toBeVisible();
  await expect(page.getByText('Page not found')).toHaveCount(0);
});
