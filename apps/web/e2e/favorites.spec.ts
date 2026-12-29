import { expect, test, type Locator, type Page } from '@playwright/test';

import { call, makeList, makeTask, valueAt, workspaceOf } from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

function isFavoriteWrite(method: string, kind: 'lists' | 'tasks') {
  return (response: { request: () => { method: () => string }; url: () => string }): boolean =>
    response.request().method() === method && new RegExp(`/favorites/${kind}/[^/]+$`).test(response.url());
}

function favoritesNav(page: Page): Locator {
  return page.getByRole('complementary', { name: 'Navigation' }).getByRole('navigation', { name: 'Favorites', exact: true });
}

test('[e2e:favorites] favorites the list and the task through the stars, sees the "Favorites" section in the sidebar (lists before tasks), reloads and unfavorites', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'favorites');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Favorite task') });
  const listStar = (pressed: boolean): Locator =>
    page.getByRole('button', { name: pressed ? `Remove the list ${list.name} from favorites` : `Add the list ${list.name} to favorites`, exact: true });
  const taskStar = (pressed: boolean): Locator =>
    taskPanel(page).getByRole('button', { name: pressed ? `Remove ${task.ref} from favorites` : `Add ${task.ref} to favorites`, exact: true });

  await page.goto(`/lists/${list.listId}`);
  await expect(listStar(false)).toHaveAttribute('aria-pressed', 'false');
  const listFavorited = page.waitForResponse(isFavoriteWrite('PUT', 'lists'));
  await listStar(false).click();
  const listResponse = await listFavorited;
  expect(listResponse.status()).toBe(200);
  expect(await listResponse.json()).toEqual({ kind: 'list', id: list.listId, favorite: true });
  await expect(listStar(true)).toHaveAttribute('aria-pressed', 'true');

  await page.goto(`/lists/${list.listId}?task=${task.ref}`);
  await expect(taskStar(false)).toBeVisible();
  const taskFavorited = page.waitForResponse(isFavoriteWrite('PUT', 'tasks'));
  await taskStar(false).click();
  const taskResponse = await taskFavorited;
  expect(taskResponse.status()).toBe(200);
  const taskBody: unknown = await taskResponse.json();
  expect(valueAt(taskBody, 'kind')).toBe('task');
  expect(valueAt(taskBody, 'id')).toBe(task.id);
  expect(valueAt(taskBody, 'favorite')).toBe(true);
  await expect(page.getByText('Task added to favorites', { exact: true })).toBeVisible();
  await expect(taskStar(true)).toBeVisible();

  const nav = favoritesNav(page);
  const listLink = nav.getByRole('link', { name: list.name, exact: true });
  const taskLink = nav.getByRole('link', { name: new RegExp(`^${task.ref} ${task.title}$`) });
  await expect(listLink).toBeVisible();
  await expect(taskLink).toBeVisible();
  const names = await nav.getByRole('link').allInnerTexts();
  const listIndex = names.findIndex((text) => text.includes(list.name));
  const taskIndex = names.findIndex((text) => text.includes(task.ref));
  expect(listIndex).toBeGreaterThanOrEqual(0);
  expect(taskIndex).toBeGreaterThan(listIndex);
  await taskLink.click();
  await expect(page).toHaveURL(new RegExp(`task=${task.ref}$`));
  await expect(taskPanel(page).getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await listLink.click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.listId}`));
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();

  await page.reload();
  await expect(listStar(true)).toBeVisible();
  await page.goto(`/lists/${list.listId}?task=${task.ref}`);
  await expect(listStar(true)).toBeVisible();
  await expect(taskStar(true)).toBeVisible();
  const stored = JSON.stringify(await call(page, 'GET', `/workspaces/${workspaceId}/favorites`));
  expect(stored).toContain(task.id);
  expect(stored).toContain(list.listId);

  const listRemoved = page.waitForResponse(isFavoriteWrite('DELETE', 'lists'));
  await listStar(true).click();
  const listRemovedResponse = await listRemoved;
  expect(listRemovedResponse.status()).toBe(200);
  expect(valueAt(await listRemovedResponse.json(), 'favorite')).toBe(false);
  const taskRemoved = page.waitForResponse(isFavoriteWrite('DELETE', 'tasks'));
  await taskStar(true).click();
  const taskRemovedResponse = await taskRemoved;
  expect(taskRemovedResponse.status()).toBe(200);
  expect(valueAt(await taskRemovedResponse.json(), 'favorite')).toBe(false);
  await expect(page.getByText('Task removed from favorites', { exact: true })).toBeVisible();
  await expect(listStar(false)).toBeVisible();
  await expect(taskStar(false)).toBeVisible();
  await expect(favoritesNav(page).getByRole('link', { name: list.name, exact: true })).toHaveCount(0);
  await expect(favoritesNav(page).getByRole('link', { name: new RegExp(task.ref) })).toHaveCount(0);
});
