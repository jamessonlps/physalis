import { expect, test } from '@playwright/test';

import { signIn } from './helpers.ts';

test('[e2e:sidebar-collapse] the button and the [ shortcut collapse and expand the menu, the choice survives a reload, and the rail’s "Docs" link opens "Docs"', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  const widthOf = async () => (await sidebar.boundingBox())?.width ?? 0;

  const collapse = sidebar.getByRole('button', { name: 'Collapse sidebar' });
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar.getByRole('link', { name: 'Physalis, go to My work' })).toBeVisible();
  const openWidth = await widthOf();

  await collapse.click();
  const expand = sidebar.getByRole('button', { name: 'Expand sidebar' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(expand).toBeFocused();
  await expect(sidebar.getByRole('link', { name: 'Physalis, go to My work' })).toHaveCount(0);
  await expect.poll(widthOf).toBeLessThanOrEqual(64);
  await expect(sidebar.getByRole('link', { name: 'Docs', exact: true })).toBeVisible();

  await page.keyboard.press('[');
  await expect(sidebar.getByRole('button', { name: 'Collapse sidebar' })).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(widthOf).toBe(openWidth);
  await page.keyboard.press('[');
  await expect(sidebar.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');

  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  await search.click();
  await page.keyboard.press('[');
  await expect(search).toHaveValue('[');
  await expect(sidebar.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await search.fill('');

  await page.reload();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(widthOf).toBeLessThanOrEqual(64);

  await sidebar.getByRole('link', { name: 'Docs', exact: true }).click();
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole('heading', { name: 'All docs', level: 1, exact: true })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: 'Docs', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('[e2e:centered-empty-state] in "Connections" with no connections, in a 1600 px window, the empty state sits at the center of the content area', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.route('**/api/workspaces/*/connections', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) });
  });
  await signIn(page);
  await page.goto('/settings/connections');

  const empty = page.getByRole('status').filter({ hasText: 'No connections yet' });
  await expect(empty).toBeVisible();
  const emptyBox = await empty.boundingBox();
  const pageBox = await page.locator('[data-slot="page"]').boundingBox();
  const mainBox = await page.locator('main#content').boundingBox();
  const navBox = await page.getByRole('navigation', { name: 'Settings sections' }).boundingBox();
  if (!emptyBox || !pageBox || !mainBox || !navBox) throw new Error('the empty state, the page, the main area or the settings navigation did not appear');

  const emptyCenter = emptyBox.x + emptyBox.width / 2;
  const columnCenter = (navBox.x + navBox.width + mainBox.x + mainBox.width) / 2;
  const pageCenter = pageBox.x + pageBox.width / 2;
  expect(Math.abs(emptyCenter - columnCenter)).toBeLessThanOrEqual(24);
  expect(Math.abs(emptyCenter - pageCenter)).toBeLessThanOrEqual(24);
  const helpBox = await page.getByRole('button', { name: 'How it works', exact: true }).boundingBox();
  if (!helpBox) throw new Error('the "How it works" button did not appear');
  expect(helpBox.x + helpBox.width).toBeLessThanOrEqual(pageBox.x + pageBox.width);
});
