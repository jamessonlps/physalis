import { expect, test, type Locator, type Page, type Response } from '@playwright/test';

import { call, dragWithMouse, groupRegion, idOf, listAt, makeList, makeTask, valueAt, workspaceOf } from './fields-and-views-kit.ts';
import { signIn } from './helpers.ts';

const LIVE = { timeout: 10_000 } as const;

async function statusNames(page: Page, ws: string, listId: string): Promise<string[]> {
  return listAt(await call(page, 'GET', `/workspaces/${ws}/lists/${listId}/statuses`), 'items').map((item) => idOf(item, 'name'));
}

async function statusId(page: Page, ws: string, listId: string, name: string): Promise<string> {
  const items = listAt(await call(page, 'GET', `/workspaces/${ws}/lists/${listId}/statuses`), 'items');
  const found = items.find((item) => valueAt(item, 'name') === name);
  if (found === undefined) throw new Error(`the list has no status ${name}`);
  return idOf(found, 'id');
}

async function columnNames(page: Page): Promise<string[]> {
  return (await page.locator('[data-slot="board-column"] h2').allInnerTexts()).map((text) => text.trim());
}

async function openBoard(page: Page, listId: string, name: string): Promise<void> {
  await page.goto(`/lists/${listId}/board`);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

async function openStatusEditor(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'More list actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit statuses' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'List statuses' })).toBeVisible();
  return dialog;
}

function statusWrite(page: Page, method: string, tail: RegExp): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === method && tail.test(new URL(response.url()).pathname));
}

test('[e2e:status-create-and-drag-column] creates "Recording" on the Board and drags it before "In progress"; the order survives a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page);
  const ws = await workspaceOf(page);
  const list = await makeList(page, ws, 'status-column');
  await openBoard(page, list.listId, list.name);
  await expect.poll(() => columnNames(page)).toEqual(['To do', 'In progress', 'Done']);

  await page.getByRole('button', { name: 'Add status', exact: true }).click();
  await page.getByRole('textbox', { name: 'New status name' }).fill('Recording');
  const created = statusWrite(page, 'POST', /\/lists\/[^/]+\/statuses$/);
  await page.getByRole('form', { name: 'New status' }).getByRole('button', { name: 'Add', exact: true }).click();
  const createdResponse = await created;
  expect(createdResponse.status()).toBe(201);
  expect(await createdResponse.json()).toMatchObject({ name: 'Recording', group: 'active' });
  await expect(groupRegion(page, 'Recording')).toBeVisible();
  await expect.poll(() => columnNames(page)).toEqual(['To do', 'In progress', 'Recording', 'Done']);

  const inProgress = await statusId(page, ws, list.listId, 'In progress');
  const reordered = statusWrite(page, 'POST', /\/lists\/[^/]+\/statuses\/[^/]+\/reorder$/);
  await dragWithMouse(page, page.getByRole('button', { name: 'Move the column Recording' }), page.getByRole('button', { name: 'Move the column In progress' }));
  const reorderResponse = await reordered;
  expect(reorderResponse.status()).toBe(200);
  expect(reorderResponse.request().postDataJSON()).toEqual({ beforeStatusId: null, afterStatusId: inProgress });
  await expect.poll(() => columnNames(page)).toEqual(['To do', 'Recording', 'In progress', 'Done']);

  expect(await statusNames(page, ws, list.listId)).toEqual(['To do', 'Recording', 'In progress', 'Done']);
  await page.reload();
  await expect(page.getByRole('heading', { name: list.name, level: 1 })).toBeVisible();
  await expect.poll(() => columnNames(page)).toEqual(['To do', 'Recording', 'In progress', 'Done']);
});

test('[e2e:status-delete-with-destination] deletes a status that has tasks by choosing the destination; the tasks show up in the destination', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page);
  const ws = await workspaceOf(page);
  const list = await makeList(page, ws, 'status-delete');
  const inProgress = await statusId(page, ws, list.listId, 'In progress');
  const done = await statusId(page, ws, list.listId, 'Done');
  const first = await makeTask(page, ws, list.listId, { title: 'Script for episode 1', statusId: inProgress });
  const second = await makeTask(page, ws, list.listId, { title: 'Script for episode 2', statusId: inProgress });
  await openBoard(page, list.listId, list.name);
  await expect(groupRegion(page, 'In progress').getByText(first.title)).toBeVisible();

  const dialog = await openStatusEditor(page);
  await expect(dialog.getByText('2 tasks', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Actions for status In progress' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();

  const confirm = page.getByRole('alertdialog', { name: 'Delete the status In progress?' });
  const destinationSelect = confirm.getByRole('combobox', { name: 'Move the tasks to' });
  await expect(destinationSelect).toHaveText('To do');
  await destinationSelect.click();
  await page.getByRole('option', { name: 'Done' }).click();
  await expect(confirm.getByText('The 2 tasks go to Done.')).toBeVisible();
  const deleted = statusWrite(page, 'DELETE', /\/lists\/[^/]+\/statuses\/[^/]+$/);
  await confirm.getByRole('button', { name: 'Delete status' }).click();
  const response = await deleted;
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).searchParams.get('targetStatusId')).toBe(done);
  expect(await response.json()).toMatchObject({ id: inProgress, movedCount: 2 });

  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(groupRegion(page, 'In progress')).toHaveCount(0);
  const destination = groupRegion(page, 'Done');
  await expect(destination.getByText(first.title)).toBeVisible();
  await expect(destination.getByText(second.title)).toBeVisible();
  expect(await statusNames(page, ws, list.listId)).toEqual(['To do', 'Done']);
  for (const task of [first, second]) expect(valueAt(await call(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'statusId')).toBe(done);
});

test('[e2e:status-template-video] applies the "Video content" template and sees the template’s columns, with the tasks in the first status of the same group', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page);
  const ws = await workspaceOf(page);
  const list = await makeList(page, ws, 'status-video');
  const inProgress = await statusId(page, ws, list.listId, 'In progress');
  const idea = await makeTask(page, ws, list.listId, { title: 'Video idea about the channel' });
  const draft = await makeTask(page, ws, list.listId, { title: "Text of the week's video", statusId: inProgress });
  await openBoard(page, list.listId, list.name);
  await expect(groupRegion(page, 'In progress').getByText(draft.title)).toBeVisible();

  const dialog = await openStatusEditor(page);
  await dialog.getByRole('button', { name: 'Apply a template or copy from another list' }).click();
  await dialog.getByRole('radio', { name: /Video content/ }).click();

  await expect(dialog.getByText('1 task from To do goes to Idea.')).toBeVisible();
  await expect(dialog.getByText('1 task from In progress goes to Script.')).toBeVisible();
  const replaced = statusWrite(page, 'PUT', /\/lists\/[^/]+\/statuses$/);
  await dialog.getByRole('button', { name: 'Apply template' }).click();
  const response = await replaced;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ source: { kind: 'template', templateId: 'video' } });
  expect(await response.json()).toMatchObject({ movedCount: 2 });

  await expect(dialog.getByRole('heading', { name: 'List statuses' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(dialog).toBeHidden();
  const model = ['Idea', 'Script', 'Recording', 'Editing', 'Review', 'Scheduled', 'Published'];
  await expect.poll(() => columnNames(page)).toEqual(model);
  expect(await statusNames(page, ws, list.listId)).toEqual(model);
  await expect(groupRegion(page, 'Idea').getByText(idea.title)).toBeVisible();
  await expect(groupRegion(page, 'Script').getByText(draft.title)).toBeVisible();
});

test('[e2e:status-other-tab-updates] with two tabs, renaming a status in one updates the other, without reloading', async ({ page, context }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await signIn(page);
  const ws = await workspaceOf(page);
  const list = await makeList(page, ws, 'status-tabs');
  await openBoard(page, list.listId, list.name);

  const other = await context.newPage();
  await other.setViewportSize({ width: 1600, height: 900 });
  const streamOpened = other.waitForResponse((response) => new URL(response.url()).pathname === '/api/events' && response.status() === 200);
  await openBoard(other, list.listId, list.name);
  await streamOpened;
  await expect(groupRegion(other, 'In progress')).toBeVisible();
  const timeOrigin = await other.evaluate(() => performance.timeOrigin);

  const dialog = await openStatusEditor(page);
  const renamed = statusWrite(page, 'PATCH', /\/lists\/[^/]+\/statuses\/[^/]+$/);
  await dialog.getByRole('textbox', { name: 'Name of status In progress' }).fill('Ongoing');
  await dialog.getByRole('textbox', { name: 'Name of status In progress' }).press('Enter');
  expect((await renamed).status()).toBe(200);

  await expect(groupRegion(other, 'Ongoing')).toBeVisible(LIVE);
  await expect(groupRegion(other, 'In progress')).toHaveCount(0);
  expect(await other.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  await expect.poll(() => columnNames(other)).toEqual(['To do', 'Ongoing', 'Done']);
  await other.close();
});
