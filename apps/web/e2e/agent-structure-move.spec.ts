import { expect, test, type Page } from '@playwright/test';

import { Api, createAgentSession, newKey, recordAt, signIn, textAt, withMcp } from './docs-and-agents-helpers.ts';
import { call } from './fields-and-views-kit.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';
import { make, shapeOf, sidebar, spacesOf, type TreeNode } from './hierarchy-kit.ts';

const LIVE = { timeout: 10_000 } as const;

function pageStreamOpened(page: Page): Promise<unknown> {
  return page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events' && response.status() === 200);
}

function rowInside(page: Page, container: string, child: string) {
  const containerRow = page.locator('[data-slot="sidebar-move-row"]').filter({ hasText: container });
  return sidebar(page).locator('li').filter({ has: containerRow }).last().locator('[data-slot="sidebar-move-row"]').filter({ hasText: child });
}

function folderNames(spaces: readonly TreeNode[], spaceId: string): string[] {
  return (spaces.find((space) => space.id === spaceId)?.folders ?? []).map((folder) => folder.name);
}

function docTitlesOf(spaces: readonly TreeNode[], spaceId: string, listId: string): string[] {
  return (spaces.find((space) => space.id === spaceId)?.lists.find((list) => list.id === listId)?.docs ?? []).map((doc) => doc.title);
}

test('[e2e:agent-moves-structure] the agent moves a folder to another space and a doc to another list, the sidebar follows live, the "Local only" space is forbidden and the session undo puts everything back', async ({ page }) => {
  test.setTimeout(150_000);
  const names = {
    home: uniqueName('Home from the agent'),
    work: uniqueName('Work from the agent'),
    local: uniqueName('Local only from the agent'),
    folder: uniqueName('Construction'),
    sub: uniqueName('Renovation'),
    inner: uniqueName('Budgets'),
    sibling: uniqueName('Sibling of the construction'),
    from: uniqueName('Minutes'),
    to: uniqueName('File'),
    doc: uniqueName('Minutes from the agent'),
  };
  await signIn(page);
  const api = new Api(page.request);
  const workspaceId = await api.workspaceId();

  const home = await make(page, workspaceId, 'spaces', { name: names.home });
  const work = await make(page, workspaceId, 'spaces', { name: names.work });
  const local = await make(page, workspaceId, 'spaces', { name: names.local });
  await call(page, 'PUT', `/workspaces/${workspaceId}/spaces/${local}/ai-policy`, { aiPolicy: 'local_only' });
  const folder = await make(page, workspaceId, 'folders', { spaceId: home, name: names.folder });
  const sub = await make(page, workspaceId, 'folders', { spaceId: home, parentFolderId: folder, name: names.sub });
  await make(page, workspaceId, 'lists', { spaceId: home, folderId: sub, name: names.inner });
  await make(page, workspaceId, 'folders', { spaceId: home, name: names.sibling });
  const from = await make(page, workspaceId, 'lists', { spaceId: home, name: names.from });
  const to = await make(page, workspaceId, 'lists', { spaceId: home, name: names.to });
  const doc = textAt(await call(page, 'POST', `/workspaces/${workspaceId}/docs`, { title: names.doc, location: { kind: 'list', id: from } }), 'id');
  const agent = await createAgentSession(api, 'Agent that moves');
  const before = await spacesOf(page, workspaceId);
  const homeShape = shapeOf(before.find((space) => space.id === home)?.folders ?? []);
  expect(folderNames(before, home)).toEqual([names.folder, names.sibling]);

  const opened = pageStreamOpened(page);
  await page.goto('/');
  await opened;
  await expect(rowInside(page, names.from, names.doc)).toBeVisible();
  await expect(rowInside(page, names.home, names.folder)).toBeVisible();

  await withMcp(agent.token, async (mcp) => {
    const movedFolder = await mcp.call('move_folder', { id: folder, spaceId: work, parentFolderId: null, idempotencyKey: newKey() });
    expect(movedFolder['changed']).toBe(true);
    await expect(rowInside(page, names.work, names.folder)).toBeVisible(LIVE);
    await expect(rowInside(page, names.work, names.inner)).toBeVisible(LIVE);
    await expect(rowInside(page, names.home, names.folder)).toHaveCount(0, LIVE);
    const movedDoc = await mcp.call('move_doc', { doc, location: { kind: 'list', id: to }, idempotencyKey: newKey() });
    expect(movedDoc['changed']).toBe(true);
    await expect(rowInside(page, names.to, names.doc)).toBeVisible(LIVE);
    await expect(rowInside(page, names.from, names.doc)).toHaveCount(0, LIVE);

    const shapeBefore = await spacesOf(page, workspaceId);
    const refused = await mcp.callRaw('move_list', { id: from, spaceId: local, folderId: null, idempotencyKey: newKey() });
    expect(refused.isError, refused.json).toBe(true);
    expect(textAt(recordAt(refused.fields, 'error'), 'code')).toBe('forbidden');
    expect(refused.json).toContain('"code":"forbidden"');
    expect(await spacesOf(page, workspaceId)).toEqual(shapeBefore);
  });

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const back = preview.getByRole('region', { name: 'Moved in the period: go back to where they were' });
  await expect(back.getByText(`From ${names.work} to ${names.home}`, { exact: true })).toBeVisible();
  await expect(back.getByText(`From ${names.home} › ${names.to} to ${names.home} › ${names.from}`, { exact: true })).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 2 items' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  const after = await spacesOf(page, workspaceId);
  expect(folderNames(after, home)).toEqual([names.folder, names.sibling]);
  expect(shapeOf(after.find((space) => space.id === home)?.folders ?? [])).toEqual(homeShape);
  expect(folderNames(after, work)).toEqual([]);
  expect(docTitlesOf(after, home, from)).toEqual([names.doc]);
  expect(docTitlesOf(after, home, to)).toEqual([]);
  await page.goto('/');
  await page.reload();
  await expect(rowInside(page, names.from, names.doc)).toBeVisible();
  await expect(rowInside(page, names.to, names.doc)).toHaveCount(0);
  await expect(rowInside(page, names.home, names.folder)).toBeVisible();
  await expect(rowInside(page, names.work, names.folder)).toHaveCount(0);
  const texts = await sidebar(page).locator('[data-slot="sidebar-move-row"]').allTextContents();
  expect(texts.findIndex((text) => text.includes(names.folder))).toBeLessThan(texts.findIndex((text) => text.includes(names.sibling)));
});
