import { expect, test, type Page, type Response } from '@playwright/test';

import { signIn, uniqueName } from './helpers.ts';
import {
  call,
  createListApi,
  createTaskApi,
  listAt,
  openApi,
  openTaskPanel,
  panelAction,
  readTask,
  send,
  taskRow,
  textAt,
  toastButton,
  toastWith,
  type Api,
  type ApiTask,
} from './organize-api.ts';

async function trashByApi(api: Api, task: { readonly id: string }): Promise<void> {
  const current = await readTask(api, task.id);
  await call(api, 'DELETE', `/tasks/${task.id}?expectedRevision=${String(current.revision)}`);
}

function deleteResponse(page: Page, taskId: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === 'DELETE' && new URL(response.url()).pathname.endsWith(`/tasks/${taskId}`));
}

function restoreResponse(page: Page, taskId: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(`/tasks/${taskId}/restore-from-trash`));
}

function expectSentWithRevision(response: Response, revision: number): void {
  expect(response.status()).toBe(200);
  expect(new URL(response.url()).searchParams.get('expectedRevision')).toBe(String(revision));
  expect(response.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
}

async function deleteFromMenu(page: Page, task: { readonly ref: string }): Promise<void> {
  await page.getByRole('button', { name: `More actions for ${task.ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Move to Trash?' })).toBeVisible();
  await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
}

function trashRow(page: Page, title: string) {
  return page.locator('[data-slot="trash-row"]').filter({ hasText: title });
}

async function trashIds(api: Api): Promise<string[]> {
  const body = await call(api, 'GET', '/trash?limit=100');
  return listAt(body, 'items').flatMap((item) => (textAt(item, 'kind') === 'task' ? [textAt(item, 'task', 'id')] : []));
}

test('[e2e:trash-delete-and-undo] deleting from the List takes the task off the List and the Board, and the notice’s "Undo" brings it back; the Board and the detail also delete', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash delete'));
  const stays = await createTaskApi(api, list.id, uniqueName('Stays'));
  const goes = await createTaskApi(api, list.id, uniqueName('Some'));
  const comesBack = await createTaskApi(api, list.id, uniqueName('Back'));
  const fromBoard = await createTaskApi(api, list.id, uniqueName('From the board'));
  const fromPanel = await createTaskApi(api, list.id, uniqueName('From the detail'));

  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, goes.title)).toBeVisible();
  const deleting = deleteResponse(page, goes.id);
  await page.getByRole('button', { name: `More actions for ${goes.ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('You can restore it for 30 days.')).toBeVisible();
  await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  expectSentWithRevision(await deleting, goes.revision);
  await expect(toastWith(page, 'Task moved to Trash', goes.ref)).toBeVisible();
  await expect(taskRow(page, goes.title)).toHaveCount(0);
  await expect(taskRow(page, stays.title)).toBeVisible();
  expect((await send(api, 'GET', `/tasks/${goes.id}`)).status).toBe(404);

  await page.goto(`/lists/${list.id}/board`);
  await expect(page.getByRole('button', { name: `${stays.ref}: ${stays.title}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `${goes.ref}: ${goes.title}`, exact: true })).toHaveCount(0);

  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, comesBack.title)).toBeVisible();
  const deletingAgain = deleteResponse(page, comesBack.id);
  await deleteFromMenu(page, comesBack);
  expect((await deletingAgain).status()).toBe(200);
  await expect(taskRow(page, comesBack.title)).toHaveCount(0);
  const restoring = restoreResponse(page, comesBack.id);
  await toastButton(page, 'Undo').click();
  expect((await restoring).status()).toBe(200);
  await expect(toastWith(page, 'Deletion undone', comesBack.ref)).toBeVisible();
  await expect(taskRow(page, comesBack.title)).toBeVisible();
  expect((await readTask(api, comesBack.id)).archivedAt).toBeNull();

  await page.goto(`/lists/${list.id}/board`);
  const card = page.getByRole('button', { name: `${fromBoard.ref}: ${fromBoard.title}`, exact: true });
  await expect(card).toBeVisible();
  const deletingCard = deleteResponse(page, fromBoard.id);
  await deleteFromMenu(page, fromBoard);
  expect((await deletingCard).status()).toBe(200);
  await expect(card).toHaveCount(0);
  await expect(toastWith(page, 'Task moved to Trash', fromBoard.ref)).toBeVisible();

  const panel = await openTaskPanel(page, list.id, fromPanel);
  const deletingPanel = deleteResponse(page, fromPanel.id);
  await panelAction(page, 'Delete');
  await page.getByRole('button', { name: 'Move to Trash', exact: true }).click();
  expect((await deletingPanel).status()).toBe(200);
  await expect(panel).toBeHidden();
  await expect(page).not.toHaveURL(/task=/);
  await expect(toastWith(page, 'Task moved to Trash', fromPanel.ref)).toBeVisible();
  const inTrash = await trashIds(api);
  expect(inTrash).toEqual(expect.arrayContaining([goes.id, fromBoard.id, fromPanel.id]));
  expect(inTrash).not.toContain(comesBack.id);
});

test('[e2e:trash-delete-and-undo] a task that changed while the screen showed it is not deleted: the notice talks about the conflict', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash conflict'));
  const task = await createTaskApi(api, list.id, uniqueName('Changed'));

  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, task.title)).toBeVisible();
  await call(api, 'PATCH', `/tasks/${task.id}`, { taskId: task.id, expectedRevision: task.revision, changes: { priority: 'high' } });

  const deleting = deleteResponse(page, task.id);
  await deleteFromMenu(page, task);
  expect((await deleting).status()).toBe(409);
  await expect(toastWith(page, `Couldn't delete ${task.ref}`, 'The task changed while you were looking at it.')).toBeVisible();
  expect((await readTask(api, task.id)).archivedAt).toBeNull();
  expect(await trashIds(api)).not.toContain(task.id);
});

test('[e2e:trash-restore] deleting a task with subtasks and restoring from "Trash" brings both back to the list', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash restore'));
  const parent = await createTaskApi(api, list.id, uniqueName('Parent'));
  const first = await createTaskApi(api, list.id, uniqueName('Sub one'), { parentTaskId: parent.id });
  const second = await createTaskApi(api, list.id, uniqueName('Sub two'), { parentTaskId: parent.id });
  await trashByApi(api, parent);

  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/trash$/);
  const row = trashRow(page, parent.title);
  await expect(row).toBeVisible();
  await expect(row.getByText('with 2 subtasks')).toBeVisible();
  await expect(row.getByText('Permanent deletion in 30 days')).toBeVisible();
  await expect(trashRow(page, first.title)).toHaveCount(0);
  await expect(trashRow(page, second.title)).toHaveCount(0);

  const restoring = restoreResponse(page, parent.id);
  await row.getByRole('button', { name: `Restore ${parent.ref}`, exact: true }).click();
  const response = await restoring;
  expect(response.status()).toBe(200);
  expect(response.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  await expect(toastWith(page, `${parent.ref} restored`, 'With 2 subtasks.')).toBeVisible();
  await expect(row).toHaveCount(0);

  for (const task of [parent, first, second]) expect((await readTask(api, task.id)).archivedAt, task.ref).toBeNull();
  expect((await readTask(api, first.id)).parentTaskId).toBe(parent.id);
  expect((await readTask(api, second.id)).parentTaskId).toBe(parent.id);
  expect(await trashIds(api)).not.toContain(parent.id);
  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, parent.title)).toBeVisible();
});

test('[e2e:trash-restore] restoring the subtask with the parent still in "Trash" shows the sentence on its row, and the other rows stay free; after the parent, it comes back', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash refusal'));
  const parent = await createTaskApi(api, list.id, uniqueName('Parent'));
  const child = await createTaskApi(api, list.id, uniqueName('Child'), { parentTaskId: parent.id });
  await trashByApi(api, child);
  await trashByApi(api, parent);

  await page.goto('/trash');
  const childRow = trashRow(page, child.title);
  const parentRow = trashRow(page, parent.title);
  await expect(childRow).toBeVisible();
  await expect(parentRow).toBeVisible();
  const refused = restoreResponse(page, child.id);
  await childRow.getByRole('button', { name: `Restore ${child.ref}`, exact: true }).click();
  expect((await refused).status()).toBe(422);
  await expect(childRow.getByRole('alert')).toHaveText('The parent task is also in Trash. Restore it first.');
  await expect(parentRow.getByRole('alert')).toHaveCount(0);
  await expect(parentRow.getByRole('button', { name: `Restore ${parent.ref}`, exact: true })).toBeEnabled();
  expect(await trashIds(api)).toContain(child.id);

  await parentRow.getByRole('button', { name: `Restore ${parent.ref}`, exact: true }).click();
  await expect(parentRow).toHaveCount(0);
  await childRow.getByRole('button', { name: `Restore ${child.ref}`, exact: true }).click();
  await expect(childRow).toHaveCount(0);
  expect((await readTask(api, child.id)).parentTaskId).toBe(parent.id);
  expect((await readTask(api, child.id)).archivedAt).toBeNull();
});

test('[e2e:trash-restore] a task that already left "Trash" elsewhere disappears from the screen with the reason notice', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash old'));
  const gone = await createTaskApi(api, list.id, uniqueName('Already gone'));
  const other = await createTaskApi(api, list.id, uniqueName('Other'));
  await trashByApi(api, gone);
  await trashByApi(api, other);

  await page.goto('/trash');
  const row = trashRow(page, gone.title);
  await expect(row).toBeVisible();
  await call(api, 'POST', `/tasks/${gone.id}/restore-from-trash`);
  const restoring = restoreResponse(page, gone.id);
  await row.getByRole('button', { name: `Restore ${gone.ref}`, exact: true }).click();
  expect((await restoring).status()).toBe(422);
  await expect(toastWith(page, 'This task already left Trash.')).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(trashRow(page, other.title).getByRole('button', { name: `Restore ${other.ref}`, exact: true })).toBeEnabled();
});

test('[e2e:trash-delete-permanently] permanently deleting from "Trash" removes the row, erases the task and the search does not find it', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash permanent'));
  const token = uniqueName('Permanent');
  const alive = await createTaskApi(api, list.id, `Alive ${token}`);
  const doomed = await createTaskApi(api, list.id, `Deleted one ${token}`);
  await trashByApi(api, doomed);

  await page.goto('/trash');
  const row = trashRow(page, doomed.title);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: `Delete ${doomed.ref} permanently`, exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText("This can't be undone.")).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toBeVisible();

  const purging = page.waitForResponse((response) => response.request().method() === 'DELETE' && new URL(response.url()).pathname.endsWith(`/trash/${doomed.id}`));
  await row.getByRole('button', { name: `Delete ${doomed.ref} permanently`, exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const response = await purging;
  expect(response.status()).toBe(200);
  expect(response.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  await expect(toastWith(page, `${doomed.ref} deleted permanently`)).toBeVisible();
  await expect(row).toHaveCount(0);

  expect(await trashIds(api)).not.toContain(doomed.id);
  expect((await send(api, 'GET', `/tasks/${doomed.id}`)).status).toBe(404);
  expect((await send(api, 'POST', `/tasks/${doomed.id}/restore-from-trash`)).status).toBe(404);

  await page.goto(`/search?q=${encodeURIComponent(token)}`);
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results.getByRole('button', { name: alive.title, exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: doomed.title, exact: true })).toHaveCount(0);
});

test('[e2e:trash-search-does-not-find] the deleted task does not appear in search or in "My work", and appears again on restore', async ({ page }) => {
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, uniqueName('Trash search'));
  const token = uniqueName('Vanished');
  const overdue = '2020-01-01';
  const alive: ApiTask = await createTaskApi(api, list.id, `Alive ${token}`, { dueDate: overdue });
  const trashed: ApiTask = await createTaskApi(api, list.id, `Deleted ${token}`, { dueDate: overdue });

  const results = page.getByRole('region', { name: 'Results' });
  const overdueRegion = page.getByRole('region', { name: /^Overdue/ });
  await page.goto(`/search?q=${encodeURIComponent(token)}`);
  await expect(results.getByRole('button', { name: trashed.title, exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: alive.title, exact: true })).toBeVisible();
  await page.goto('/');
  await expect(overdueRegion.getByText(trashed.title)).toBeVisible();

  await trashByApi(api, trashed);

  await page.goto(`/search?q=${encodeURIComponent(token)}`);
  await expect(results.getByRole('button', { name: alive.title, exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: trashed.title, exact: true })).toHaveCount(0);
  await page.goto('/');
  await expect(overdueRegion.getByText(alive.title)).toBeVisible();
  await expect(overdueRegion.getByText(trashed.title)).toHaveCount(0);

  await call(api, 'POST', `/tasks/${trashed.id}/restore-from-trash`);
  await page.goto(`/search?q=${encodeURIComponent(token)}`);
  await expect(results.getByRole('button', { name: trashed.title, exact: true })).toBeVisible();
});
