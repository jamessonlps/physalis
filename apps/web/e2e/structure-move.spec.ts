import { expect, test, type Locator, type Page } from '@playwright/test';

import { holdWrite, settledBox, watchSnapback } from './drag-kit.ts';
import { call, workspaceOf } from './fields-and-views-kit.ts';
import { make, row, shapeOf, sidebar, spacesOf } from './hierarchy-kit.ts';
import { signIn, uniqueName } from './helpers.ts';

async function openMenu(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
}

function moveResponse(page: Page, kind: 'spaces' | 'folders' | 'lists' | 'docs') {
  return page.waitForResponse((response) => response.request().method() === 'POST' && new RegExp(`/${kind}/[^/]+/(move|reorder)$`).test(response.url()));
}

async function dragInto(page: Page, source: string, target: string, whileOver?: Locator): Promise<void> {
  const handle = row(page, source).locator('[data-slot="sidebar-drag-handle"]');
  const targetRow = row(page, target);
  await targetRow.scrollIntoViewIfNeeded();
  await row(page, source).scrollIntoViewIfNeeded();
  await expect(handle).toBeInViewport();
  await expect(targetRow).toBeInViewport();
  const from = await settledBox(page, handle);
  const to = await settledBox(page, targetRow);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
  if (whileOver !== undefined) await expect(whileOver).toBeVisible();
  await expect(sidebar(page).locator('[data-slot="sidebar-drop-inside"]')).toBeVisible();
}

test('[e2e:structure-move] "Move to…" takes a folder to a "Local only" space only after the warning, and "Undo" brings it back before its sibling', async ({ page }) => {
  const names = {
    cloud: uniqueName('Cloud'),
    local: uniqueName('Local only'),
    folder: uniqueName('Clients'),
    sub: uniqueName('Active'),
    list: uniqueName('Deliveries'),
    sibling: uniqueName('Sibling'),
    deep: [uniqueName('Deep 1'), uniqueName('Deep 2'), uniqueName('Deep 3')],
  };
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const cloud = await make(page, workspaceId, 'spaces', { name: names.cloud });
  const local = await make(page, workspaceId, 'spaces', { name: names.local });
  await call(page, 'PUT', `/workspaces/${workspaceId}/spaces/${local}/ai-policy`, { aiPolicy: 'local_only' });
  const folder = await make(page, workspaceId, 'folders', { spaceId: cloud, name: names.folder });
  const sub = await make(page, workspaceId, 'folders', { spaceId: cloud, parentFolderId: folder, name: names.sub });
  await make(page, workspaceId, 'lists', { spaceId: cloud, folderId: sub, name: names.list });
  await make(page, workspaceId, 'folders', { spaceId: cloud, name: names.sibling });
  let parent: string | null = null;
  for (const name of names.deep) parent = await make(page, workspaceId, 'folders', { spaceId: cloud, parentFolderId: parent, name });
  const cloudShape = () => spacesOf(page, workspaceId).then((spaces) => shapeOf(spaces.find((space) => space.id === cloud)?.folders ?? []));
  const before = [
    [names.folder, [[names.sub, [], [names.list]]], []],
    [names.sibling, [], []],
    [names.deep[0], [[names.deep[1], [[names.deep[2], [], []]], []]], []],
  ];

  let moves = 0;
  await page.route(/\/folders\/[^/]+\/move$/, async (route) => {
    moves += 1;
    await route.continue();
  });
  await page.goto('/');
  await expect(row(page, names.folder)).toBeVisible();

  await openMenu(page, names.folder);
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const dialog = page.getByRole('dialog', { name: new RegExp(`Move folder ${names.folder}`) });
  await dialog.getByRole('combobox', { name: 'Destination' }).click();
  const self = page.getByRole('option', { name: new RegExp(names.folder) });
  await expect(self).toHaveAttribute('aria-disabled', 'true');
  await expect(self).toContainText('This is the same folder');
  const tooDeep = page.getByRole('option', { name: new RegExp(names.deep[2] ?? '') });
  await expect(tooDeep).toHaveAttribute('aria-disabled', 'true');
  await expect(tooDeep).toContainText('Goes past the limit of 4 levels');

  await page.getByRole('option', { name: new RegExp(names.local) }).click();
  await expect(dialog.getByRole('note')).toContainText('Move to a Local only space?');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(moves).toBe(0);
  await page.reload();
  await expect(row(page, names.folder)).toBeVisible();
  expect(moves).toBe(0);
  expect(await cloudShape()).toEqual(before);

  let refused = false;
  await page.route(/\/folders\/[^/]+\/move$/, async (route) => {
    if (refused) {
      await route.fallback();
      return;
    }
    refused = true;
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'validation', message: 'Invalid request.', traceId: '0'.repeat(32), details: { issues: [{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }] } } }),
    });
  });
  await openMenu(page, names.folder);
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  await page.getByRole('combobox', { name: 'Destination' }).click();
  await page.getByRole('option', { name: new RegExp(names.local) }).click();
  await page.getByRole('button', { name: 'Move anyway' }).click();
  const again = page.getByRole('alertdialog', { name: 'Move to a Local only space?' });
  await expect(again).toBeVisible();
  const moved = moveResponse(page, 'folders');
  await again.getByRole('button', { name: 'Move anyway' }).click();
  expect((await moved).status()).toBe(200);
  await expect(page.getByText(/Folder moved/).first()).toBeVisible();
  const localShape = await spacesOf(page, workspaceId).then((spaces) => shapeOf(spaces.find((space) => space.id === local)?.folders ?? []));
  expect(localShape).toEqual([[names.folder, [[names.sub, [], [names.list]]], []]]);

  const undone = moveResponse(page, 'folders');
  await page.getByRole('button', { name: 'Undo' }).first().click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByText('Move undone')).toBeVisible();
  await page.reload();
  await expect(row(page, names.folder)).toBeVisible();
  expect(await cloudShape()).toEqual(before);
});

test('[e2e:structure-move] "Move up" and "Move down" reorder two spaces and two lists, and the order survives the reload', async ({ page }) => {
  const first = uniqueName('First');
  const second = uniqueName('Second');
  const [listA, listB] = [uniqueName('List A'), uniqueName('List B')];
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const firstId = await make(page, workspaceId, 'spaces', { name: first });
  const secondId = await make(page, workspaceId, 'spaces', { name: second });
  await make(page, workspaceId, 'lists', { spaceId: firstId, name: listA });
  await make(page, workspaceId, 'lists', { spaceId: firstId, name: listB });
  await page.goto('/');
  await expect(row(page, second)).toBeVisible();

  const reordered = moveResponse(page, 'spaces');
  await openMenu(page, second);
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  expect((await reordered).status()).toBe(200);
  const moved = moveResponse(page, 'lists');
  await openMenu(page, listA);
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  expect((await moved).status()).toBe(200);

  await page.reload();
  await expect(row(page, second)).toBeVisible();
  const spaces = await spacesOf(page, workspaceId);
  const ids = spaces.map((space) => space.id);
  expect(ids.indexOf(secondId)).toBe(ids.indexOf(firstId) - 1);
  expect(spaces.find((space) => space.id === firstId)?.lists.map((list) => list.name)).toEqual([listB, listA]);
  const rows = sidebar(page).locator('[data-slot="sidebar-move-row"]');
  await expect(rows.filter({ hasText: second }).first()).toBeVisible();
  const texts = await rows.allTextContents();
  expect(texts.findIndex((text) => text.includes(second))).toBeLessThan(texts.findIndex((text) => text.includes(first)));
  expect(texts.findIndex((text) => text.includes(listB))).toBeLessThan(texts.findIndex((text) => text.includes(listA)));
});

test('[e2e:structure-move] dragging a list by its handle into a collapsed folder opens it on hover and drops the list inside, without snapping back', async ({ page }) => {
  const space = uniqueName('Dragging');
  const folder = uniqueName('Closed folder');
  const inside = uniqueName('Already inside');
  const dragged = uniqueName('Dragged');
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const spaceId = await make(page, workspaceId, 'spaces', { name: space });
  const folderId = await make(page, workspaceId, 'folders', { spaceId, name: folder });
  await make(page, workspaceId, 'lists', { spaceId, folderId, name: inside });
  await make(page, workspaceId, 'lists', { spaceId, name: dragged });
  await page.goto('/');
  await expect(row(page, inside)).toBeVisible();

  await sidebar(page).getByRole('button', { name: folder, exact: true }).click();
  await expect(row(page, inside)).toBeHidden();

  const spaceChildren = sidebar(page).locator('li').filter({ has: page.getByRole('button', { name: space, exact: true }) }).locator(':scope > ul');
  await watchSnapback(spaceChildren, 'li', dragged, true);
  const write = await holdWrite(page, /\/lists\/[^/]+\/move$/, 'POST');
  try {
    await dragInto(page, dragged, folder, row(page, inside));
    const response = moveResponse(page, 'lists');
    await page.mouse.up();

    const folderItem = sidebar(page).locator('li').filter({ has: page.getByRole('button', { name: folder, exact: true }) });
    await expect(folderItem.locator('[data-slot="sidebar-move-row"]').filter({ hasText: dragged })).toBeVisible();
    await expect(spaceChildren).toHaveAttribute('data-snapback-count', '0');
    expect(write.seen()).toBe(true);
    write.release();
    expect((await response).status()).toBe(200);
    await expect(spaceChildren).toHaveAttribute('data-snapback-count', '0');
  } finally {
    await write.dispose();
  }

  await page.reload();
  await expect(row(page, space)).toBeVisible();
  const tree = (await spacesOf(page, workspaceId)).find((item) => item.id === spaceId);
  expect(tree?.lists).toEqual([]);
  expect(tree?.folders[0]?.lists.map((list) => list.name)).toEqual([inside, dragged]);
});

test('[e2e:structure-move] dragging a doc onto another list moves it there, and "Docs here" of the new list shows it, also after the reload', async ({ page }) => {
  const space = uniqueName('Dragged docs');
  const [from, to] = [uniqueName('Source'), uniqueName('Destination')];
  const title = uniqueName('Traveling doc');
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const spaceId = await make(page, workspaceId, 'spaces', { name: space });
  const fromId = await make(page, workspaceId, 'lists', { spaceId, name: from });
  const toId = await make(page, workspaceId, 'lists', { spaceId, name: to });
  await call(page, 'POST', `/workspaces/${workspaceId}/docs`, { title, location: { kind: 'list', id: fromId } });
  await page.goto('/');
  await expect(row(page, title)).toBeVisible();

  await dragInto(page, title, to);
  const response = moveResponse(page, 'docs');
  await page.mouse.up();
  expect((await response).status()).toBe(200);

  const docsHere = async () => {
    await openMenu(page, to);
    await page.getByRole('menuitem', { name: 'Docs here' }).click();
    await expect(page.getByRole('main').getByText(title)).toBeVisible();
  };
  await docsHere();
  await page.reload();
  await expect(page.getByRole('main').getByText(title)).toBeVisible();
  const tree = (await spacesOf(page, workspaceId)).find((item) => item.id === spaceId);
  expect(tree?.lists.find((list) => list.id === toId)?.docs.map((doc) => doc.title)).toEqual([title]);
  expect(tree?.lists.find((list) => list.id === fromId)?.docs).toEqual([]);
  await docsHere();
});
