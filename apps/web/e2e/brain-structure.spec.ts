import { expect, test, type Page } from '@playwright/test';

import { answers, askInChat, lastAnswerDone, openChat } from './ai-and-search-kit.ts';
import { call, workspaceOf } from './fields-and-views-kit.ts';
import { make, row, sidebar, spacesOf, type TreeNode } from './hierarchy-kit.ts';
import { signIn, uniqueName } from './helpers.ts';

async function spaceWithList(page: Page, workspaceId: string, names: { space: string; list: string }): Promise<{ spaceId: string; listId: string }> {
  const spaceId = await make(page, workspaceId, 'spaces', { name: names.space });
  const first = (await spacesOf(page, workspaceId))[0];
  if (first !== undefined && first.id !== spaceId) await call(page, 'POST', `/workspaces/${workspaceId}/spaces/${spaceId}/reorder`, { beforeSpaceId: null, afterSpaceId: first.id });
  const listId = await make(page, workspaceId, 'lists', { spaceId, name: names.list });
  return { spaceId, listId };
}

async function spaceNode(page: Page, workspaceId: string, spaceId: string): Promise<TreeNode | undefined> {
  return (await spacesOf(page, workspaceId)).find((space) => space.id === spaceId);
}

async function shapeOfSpace(page: Page, workspaceId: string, spaceId: string): Promise<unknown> {
  const space = await spaceNode(page, workspaceId, spaceId);
  return space === undefined ? null : { folders: space.folders.map((folder) => [folder.name, folder.lists.map((list) => list.name)]), lists: space.lists.map((list) => list.name) };
}

const undoResponse = (page: Page) => page.waitForResponse((response) => response.request().method() === 'POST' && /\/structure-actions\/[^/]+\/undo$/.test(response.url()));

test('[e2e:brain-moves-structure] the Brain creates a folder and moves a list into it from the chat; the cards undo both', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const names = { space: uniqueName('Brain Home'), list: uniqueName('Brain Shopping'), folder: uniqueName('Brain Construction') };
  const { spaceId } = await spaceWithList(page, workspaceId, names);
  await page.goto('/');
  await expect(row(page, names.list)).toBeVisible();

  await openChat(page);
  await askInChat(page, `create the folder "${names.folder}" in "${names.space}"`);
  await lastAnswerDone(page);
  const created = answers(page).first().getByRole('region', { name: `Created the folder: ${names.folder}` });
  await expect(created.getByText('Done by Brain')).toBeVisible();
  await expect(created.getByText(`In ${names.space}`, { exact: true })).toBeVisible();
  await expect(sidebar(page).getByText(names.folder, { exact: true })).toBeVisible();
  await expect.poll(() => shapeOfSpace(page, workspaceId, spaceId)).toEqual({ folders: [[names.folder, []]], lists: [names.list] });

  await askInChat(page, `move the list "${names.list}" to "${names.folder}"`);
  await lastAnswerDone(page);
  const moved = answers(page).last().getByRole('region', { name: `Moved the list: ${names.list}` });
  await expect(moved.getByText(`From ${names.space} to ${names.space} › ${names.folder}`, { exact: true })).toBeVisible();
  await expect(row(page, names.list)).toBeVisible();
  await expect.poll(() => shapeOfSpace(page, workspaceId, spaceId)).toEqual({ folders: [[names.folder, [names.list]]], lists: [] });

  const movedBack = undoResponse(page);
  await moved.getByRole('button', { name: 'Undo', exact: true }).click();
  const back = await movedBack;
  expect(back.status()).toBe(200);
  expect(back.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  await expect(moved.getByText('Undone', { exact: true })).toBeVisible();
  await expect.poll(() => shapeOfSpace(page, workspaceId, spaceId)).toEqual({ folders: [[names.folder, []]], lists: [names.list] });

  const archived = undoResponse(page);
  await created.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await archived).status()).toBe(200);
  await expect(created.getByText('The folder was archived', { exact: true })).toBeVisible();
  await expect(sidebar(page).getByText(names.folder, { exact: true })).toHaveCount(0);
  await expect.poll(() => shapeOfSpace(page, workspaceId, spaceId)).toEqual({ folders: [], lists: [names.list] });

  await page.reload();
  await expect(row(page, names.list)).toBeVisible();
  await expect(sidebar(page).getByText(names.folder, { exact: true })).toHaveCount(0);
  expect(await shapeOfSpace(page, workspaceId, spaceId)).toEqual({ folders: [], lists: [names.list] });
});

test('[e2e:brain-abilities-off] with "Create and move folders, lists, and docs" off, the Brain says so in the chat and changes nothing', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const names = { space: uniqueName('Locked home'), list: uniqueName('Locked list'), folder: uniqueName('Refused folder') };
  const { spaceId } = await spaceWithList(page, workspaceId, names);
  try {
    await page.goto('/settings/ai');
    const toggle = page.getByRole('switch', { name: /Create and move folders, lists, and docs/ });
    await expect(toggle).toBeChecked();
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/ai/brain-abilities'));
    await toggle.click();
    expect((await saved).status()).toBe(200);
    await expect(toggle).not.toBeChecked();
    await page.reload();
    await expect(page.getByRole('switch', { name: /Create and move folders, lists, and docs/ })).not.toBeChecked();

    const before = await shapeOfSpace(page, workspaceId, spaceId);
    await openChat(page);
    await askInChat(page, `create the folder "${names.folder}" in "${names.space}"`);
    const answer = await lastAnswerDone(page);
    await expect(answer.getByText('This is turned off in Settings › AI.', { exact: false })).toBeVisible();
    await expect(answer.locator('[data-slot="chat-structure-action"]')).toHaveCount(0);
    expect(await shapeOfSpace(page, workspaceId, spaceId)).toEqual(before);
  } finally {
    await call(page, 'PUT', `/workspaces/${workspaceId}/ai/brain-abilities`, { group: 'structure', enabled: true });
  }
});
