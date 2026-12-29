import { expect, test, type Page } from '@playwright/test';

import { signIn, taskPanel, uniqueName } from './helpers.ts';
import {
  archivedTotal,
  archiveTasksApi,
  call,
  chooseDestination,
  createListApi,
  createManyTasks,
  createTaskApi,
  listAt,
  numberAt,
  openApi,
  openTaskPanel,
  panelAction,
  postResponse,
  readTask,
  requestBody,
  send,
  taskRow,
  textAt,
  toastButton,
  updateTaskApi,
  type Api,
  type ApiList,
  type ApiTask,
} from './organize-api.ts';

function totalText(total: number): string {
  return `${String(total)} ${total === 1 ? 'archived task' : 'archived tasks'}`;
}

function archivedRow(page: Page, title: string) {
  return page.locator('[data-slot="archived-row"]').filter({ has: page.getByText(title, { exact: true }) });
}

async function listWithFamily(api: Api, run: string): Promise<{ list: ApiList; mother: ApiTask; todoSub: ApiTask; doneSub: ApiTask }> {
  const list = await createListApi(api, `List ${run}`);
  const mother = await createTaskApi(api, list.id, `Parent ${run}`, { statusId: list.statuses.active });
  const todoSub = await createTaskApi(api, list.id, `Sub to do ${run}`, { parentTaskId: mother.id });
  const doneSub = await createTaskApi(api, list.id, `Sub done ${run}`, { parentTaskId: mother.id, statusId: list.statuses.done });
  return { list, mother, todoSub, doneSub };
}

test('[e2e:archive-restore] archives through the panel and undoes, archives again, restores through "Archived" with "Undo", and after a reload the tree comes back whole', async ({ page }) => {
  const run = uniqueName('arch');
  await signIn(page);
  const api = await openApi(page);
  const { list, mother, todoSub, doneSub } = await listWithFamily(api, run);
  const listUrl = `/lists/${list.id}`;

  await openTaskPanel(page, list.id, mother);
  const revision = (await readTask(api, mother.id)).revision;
  const archive = postResponse(page, '/tasks/archive');
  await panelAction(page, 'Archive');
  const archived = await archive;
  expect(archived.status()).toBe(200);
  expect(requestBody(archived)).toEqual({ tasks: [{ taskId: mother.id, expectedRevision: revision }] });
  await expect(page.getByText(`${mother.ref} archived`, { exact: true })).toBeVisible();
  await expect(page.getByText("With 2 subtasks. It's in Archived.", { exact: true })).toBeVisible();
  await expect(taskPanel(page)).toHaveCount(0);
  await expect(taskRow(page, mother.title)).toHaveCount(0);

  const restore = postResponse(page, '/tasks/restore');
  await toastButton(page, 'Undo').click();
  const restored = await restore;
  expect(restored.status()).toBe(200);
  expect(requestBody(restored)).toEqual({ taskIds: [mother.id] });
  expect(listAt(await restored.json(), 'restored')).toHaveLength(3);
  await expect(page.getByText('Archive undone', { exact: true })).toBeVisible();
  await expect(taskRow(page, mother.title)).toBeVisible();
  for (const task of [mother, todoSub, doneSub]) expect((await readTask(api, task.id)).archivedAt).toBeNull();

  await openTaskPanel(page, list.id, mother);
  const secondRevision = (await readTask(api, mother.id)).revision;
  const secondArchive = postResponse(page, '/tasks/archive');
  await panelAction(page, 'Archive');
  expect(requestBody(await secondArchive)).toEqual({ tasks: [{ taskId: mother.id, expectedRevision: secondRevision }] });
  await expect(taskRow(page, mother.title)).toHaveCount(0);

  await page.goto('/archived');
  await expect(page.getByRole('heading', { name: 'Archived', level: 1 })).toBeVisible();
  await expect(page.getByText('Page not found')).toHaveCount(0);
  const row = archivedRow(page, mother.title);
  await expect(row).toBeVisible();
  await expect(row.getByText('· with 2 subtasks')).toBeVisible();
  await expect(row.getByText(/^Archived on [A-Z][a-z]{2} \d{1,2}, \d{4}/)).toContainText('by you');
  await expect(row.getByText(new RegExp(`List ${run}$`))).toBeVisible();
  await expect(page.getByText(todoSub.title)).toHaveCount(0);
  await expect(page.getByText(doneSub.title)).toHaveCount(0);
  await expect(page.getByText(totalText(await archivedTotal(api)), { exact: true })).toBeVisible();

  const restoreFromScreen = postResponse(page, '/tasks/restore');
  await page.getByRole('button', { name: `Restore ${mother.ref}` }).click();
  const screenRestored = await restoreFromScreen;
  expect(screenRestored.status()).toBe(200);
  expect(requestBody(screenRestored)).toEqual({ taskIds: [mother.id] });
  await expect(page.getByText(`${mother.ref} restored`, { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`^Went back to .*List ${run}\\. With 2 subtasks\\.$`))).toBeVisible();
  await expect(row).toHaveCount(0);
  const restoredMother = listAt(await screenRestored.json(), 'restored').find((item) => textAt(item, 'id') === mother.id);
  const undoArchive = postResponse(page, '/tasks/archive');
  await toastButton(page, 'Undo').click();
  expect(requestBody(await undoArchive)).toEqual({ tasks: [{ taskId: mother.id, expectedRevision: numberAt(restoredMother, 'revision') }] });
  await expect(page.getByText('Restore undone', { exact: true })).toBeVisible();
  await expect(row).toBeVisible();
  await expect(row.getByText('· with 2 subtasks')).toBeVisible();

  await page.getByRole('button', { name: `Restore ${mother.ref}` }).click();
  await expect(page.getByText(`${mother.ref} restored`, { exact: true }).last()).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.goto(listUrl);
  await page.reload();
  await expect(taskRow(page, mother.title)).toBeVisible();
  const [m, a, b] = await Promise.all([readTask(api, mother.id), readTask(api, todoSub.id), readTask(api, doneSub.id)]);
  expect([m.archivedAt, a.archivedAt, b.archivedAt]).toEqual([null, null, null]);
  expect([m.statusId, a.statusId, b.statusId]).toEqual([list.statuses.active, list.statuses.todo, list.statuses.done]);
  expect([a.parentTaskId, b.parentTaskId]).toEqual([mother.id, mother.id]);
});

test('[e2e:archived-search-and-pages] 106 archived: the server’s total, 100 rows, and the server search without accents and without switching cursor', async ({ page }) => {
  test.setTimeout(240_000);
  const run = uniqueName('archmany');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const tasks = await createManyTasks(api, list.id, run, 105);
  const coffee = await createTaskApi(api, list.id, `${run} special café`);
  await archiveTasksApi(api, [...tasks, coffee]);
  const total = await archivedTotal(api);
  expect(total).toBeGreaterThanOrEqual(106);

  const archivedRequests: URL[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/archived-tasks')) archivedRequests.push(url);
  });
  const failed: number[] = [];
  page.on('response', (response) => {
    if (response.url().includes('/archived-tasks') && response.status() === 422) failed.push(response.status());
  });
  const rows = page.locator('[data-slot="archived-row"]');
  const loadMore = page.getByRole('button', { name: 'Load more archived tasks' });
  const search = page.getByRole('textbox', { name: 'Search archived tasks' });

  const first = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.request().method() === 'GET');
  await page.goto('/archived');
  expect((await first).status()).toBe(200);
  await expect(page.getByText(totalText(total), { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(100);
  await expect(loadMore).toBeVisible();
  expect(archivedRequests).toHaveLength(1);
  expect(archivedRequests[0]?.searchParams.get('limit')).toBe('100');
  expect(archivedRequests[0]?.searchParams.has('cursor')).toBe(false);
  expect(archivedRequests[0]?.searchParams.has('q')).toBe(false);

  const byPrefix = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes('q='));
  await search.pressSequentially(run);
  expect((await byPrefix).status()).toBe(200);
  await expect(rows).toHaveCount(100);
  await expect(loadMore).toBeVisible();
  await expect(page.getByText(totalText(total), { exact: true })).toBeVisible();
  const searches = archivedRequests.filter((url) => url.searchParams.has('q'));
  expect(searches).toHaveLength(1);
  expect(searches[0]?.searchParams.get('q')).toBe(run);
  expect(searches[0]?.searchParams.has('cursor')).toBe(false);
  await expect(rows.first().locator('mark')).toHaveText(run);

  const target = tasks[41];
  if (target === undefined) throw new Error('task 42 missing');
  const byRef = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes(`q=${target.ref}`));
  await search.fill(target.ref);
  expect((await byRef).status()).toBe(200);
  await expect(rows).toHaveCount(1);
  await expect(archivedRow(page, target.title)).toBeVisible();
  await expect(loadMore).toHaveCount(0);

  const byText = page.waitForResponse((response) => response.url().includes('/archived-tasks') && response.url().includes('CAFE'));
  await search.fill(`${run.toUpperCase()} SPECIAL CAFE`);
  expect((await byText).status()).toBe(200);
  await expect(rows).toHaveCount(1);
  await expect(archivedRow(page, `${run} special café`)).toBeVisible();

  await search.fill('zzzz-no-result');
  await expect(page.getByText('No archived tasks match this text', { exact: true })).toBeVisible();
  await expect(page.getByText(totalText(total), { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Clear search' }).first().click();
  await expect(rows).toHaveCount(100);
  await expect(loadMore).toBeVisible();
  expect(failed).toEqual([]);
});

test('[e2e:move-between-lists] moves through the panel and through the page, with the status mapping, "Undo", same destination and a task archived in another tab', async ({ page }) => {
  const run = uniqueName('move');
  await page.route('**/api/events', () => undefined);
  await signIn(page);
  const api = await openApi(page);
  const { list: from, mother, todoSub, doneSub } = await listWithFamily(api, run);
  const to = await createListApi(api, `Destination ${run}`);
  const family = [mother, todoSub, doneSub];

  await openTaskPanel(page, from.id, mother);
  await panelAction(page, 'Move to another list');
  const dialog = page.getByRole('dialog', { name: `Move ${mother.ref}` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(`with 2 subtasks: ${todoSub.ref}, ${doneSub.ref}`)).toBeVisible();
  await chooseDestination(page, to.name);

  for (const status of ['To do', 'In progress', 'Done']) {
    await expect(dialog.getByRole('combobox', { name: `Destination status for ${status}` })).toBeVisible();
  }
  await dialog.getByRole('combobox', { name: 'Destination status for In progress' }).click();
  await page.getByRole('option', { name: 'To do' }).click();
  const motherRevision = (await readTask(api, mother.id)).revision;
  const move = postResponse(page, '/tasks/move');
  await dialog.getByRole('button', { name: 'Move task' }).click();
  const moved = await move;
  expect(moved.status()).toBe(200);
  const sent = requestBody(moved);
  expect(textAt(sent, 'toListId')).toBe(to.id);
  expect(listAt(sent, 'tasks')).toEqual([{ taskId: mother.id, expectedRevision: motherRevision }]);
  expect(listAt(sent, 'statusMap')).toHaveLength(3);
  expect(listAt(sent, 'statusMap')).toContainEqual({ fromStatusId: from.statuses.active, toStatusId: to.statuses.todo });
  await expect(page.getByText(`1 task moved to ${to.name}`, { exact: true })).toBeVisible();
  await expect(page.getByText('With 2 subtasks.', { exact: true })).toBeVisible();
  const [m1, a1, b1] = await Promise.all(family.map((task) => readTask(api, task.id)));
  expect([m1?.listId, a1?.listId, b1?.listId]).toEqual([to.id, to.id, to.id]);
  expect([m1?.statusId, a1?.statusId, b1?.statusId]).toEqual([to.statuses.todo, to.statuses.todo, to.statuses.done]);
  expect([m1?.ref, a1?.ref, b1?.ref]).toEqual(family.map((task) => task.ref));
  expect([a1?.parentTaskId, b1?.parentTaskId]).toEqual([mother.id, mother.id]);
  await expect(taskRow(page, mother.title)).toHaveCount(0);

  const undo = postResponse(page, '/tasks/move/undo');
  await toastButton(page, 'Undo').click();
  expect((await undo).status()).toBe(200);
  await expect(page.getByText('Move undone', { exact: true })).toBeVisible();
  const [m2, a2, b2] = await Promise.all(family.map((task) => readTask(api, task.id)));
  expect([m2?.listId, a2?.listId, b2?.listId]).toEqual([from.id, from.id, from.id]);
  expect([m2?.statusId, a2?.statusId, b2?.statusId]).toEqual([from.statuses.active, from.statuses.todo, from.statuses.done]);

  await page.goto(`/tasks/${mother.ref}/move`);
  await expect(page.getByRole('heading', { name: `Move ${mother.ref}`, level: 1 })).toBeVisible();
  await expect(page.getByText('Page not found')).toHaveCount(0);
  await chooseDestination(page, to.name);
  const pageMove = postResponse(page, '/tasks/move');
  await page.getByRole('button', { name: 'Move task' }).click();
  expect((await pageMove).status()).toBe(200);
  await expect(page.getByText(`${mother.ref} moved`, { exact: true })).toBeVisible();
  await expect(page.getByText('With 2 subtasks.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/lists/${to.id}/board\\?task=${mother.ref}$`));
  await expect(taskPanel(page).getByRole('heading', { name: mother.title, level: 2 })).toBeVisible();
  expect((await readTask(api, mother.id)).statusId).toBe(to.statuses.active);

  await page.goto(`/tasks/${mother.ref}/move`);
  await expect(page.getByRole('heading', { name: `Move ${mother.ref}`, level: 1 })).toBeVisible();
  await chooseDestination(page, to.name);
  await expect(page.getByText('The task is already in this list. Choose another.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move task' })).toBeDisabled();
  await chooseDestination(page, from.name);
  await expect(page.getByRole('button', { name: 'Move task' })).toBeEnabled();
  const motherNow = await readTask(api, mother.id);
  await call(api, 'POST', '/tasks/move', { tasks: [{ taskId: mother.id, expectedRevision: motherNow.revision }], toListId: from.id });
  await page.getByRole('button', { name: 'Move task' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The task is already in this list.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move task' })).toBeVisible();

  const lone = await createTaskApi(api, from.id, `Loose ${run}`);
  await openTaskPanel(page, from.id, lone);
  await panelAction(page, 'Move to another list');
  const loneDialog = page.getByRole('dialog', { name: `Move ${lone.ref}` });
  await expect(loneDialog).toBeVisible();
  await chooseDestination(page, to.name);
  await archiveTasksApi(api, [lone]);
  await loneDialog.getByRole('button', { name: 'Move task' }).click();
  await expect(page.getByText(`Couldn't move ${lone.ref}`, { exact: true })).toBeVisible();
  await expect(page.getByText('The destination list or the task no longer exists.', { exact: true })).toBeVisible();
  await expect(loneDialog).toHaveCount(0);
  const loneAfter = await send(api, 'GET', `/tasks/${lone.id}`);
  expect(textAt(loneAfter.body, 'listId')).toBe(from.id);
});

test('[e2e:reparent] makes a subtask, blocks one that already has subtasks, promotes and refuses the revision conflict', async ({ page }) => {
  const run = uniqueName('repai');
  await page.route('**/api/events', () => undefined);
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const x = await createTaskApi(api, list.id, `X ${run}`);
  const y = await createTaskApi(api, list.id, `Y ${run}`);
  const z = await createTaskApi(api, list.id, `Z ${run}`);
  const w = await createTaskApi(api, list.id, `W ${run}`, { parentTaskId: z.id });
  const v = await createTaskApi(api, list.id, `V ${run}`);

  await openTaskPanel(page, list.id, x);
  await panelAction(page, 'Make subtask of…');
  const attach = page.getByRole('dialog', { name: `Make ${x.ref} a subtask of…` });
  await expect(attach).toBeVisible();
  await expect(attach.getByRole('option', { name: new RegExp(`^${y.ref}`) })).toBeVisible();
  await expect(attach.getByRole('option', { name: new RegExp(`^${z.ref}`) })).toBeVisible();
  await expect(attach.getByRole('option', { name: new RegExp(`^${x.ref}`) })).toHaveCount(0);
  await attach.getByRole('option', { name: new RegExp(`^${y.ref}`) }).click();
  await expect(attach.getByText(`${x.ref} becomes a subtask of ${y.ref}.`)).toBeVisible();
  const xRevision = (await readTask(api, x.id)).revision;
  const attached = postResponse(page, '/parent');
  await attach.getByRole('button', { name: 'Make subtask' }).click();
  const attachedResponse = await attached;
  expect(attachedResponse.status()).toBe(200);
  expect(requestBody(attachedResponse)).toEqual({ expectedRevision: xRevision, parentTaskId: y.id });
  await expect(page.getByText(`${x.ref} became a subtask of ${y.ref}`, { exact: true })).toBeVisible();
  expect((await readTask(api, x.id)).parentTaskId).toBe(y.id);
  await expect(taskRow(page, x.title)).toHaveCount(0);
  await openTaskPanel(page, list.id, y);
  await expect(taskPanel(page).getByText(x.title, { exact: true })).toBeVisible();

  await openTaskPanel(page, list.id, z);
  await panelAction(page, 'Make subtask of…');
  const blocked = page.getByRole('dialog', { name: `Make ${z.ref} a subtask of…` });
  await expect(blocked.getByText(`${z.ref} has 1 subtask. A subtask has no subtasks: promote or move its subtasks first.`)).toBeVisible();
  await expect(blocked.getByRole('option', { name: new RegExp(`^${y.ref}`) })).toHaveAttribute('aria-disabled', 'true');
  await expect(blocked.getByRole('button', { name: 'Make subtask' })).toBeDisabled();
  await blocked.getByRole('button', { name: 'Cancel' }).click();
  await expect(blocked).toHaveCount(0);

  await openTaskPanel(page, list.id, v);
  await panelAction(page, 'Make subtask of…');
  const other = page.getByRole('dialog', { name: `Make ${v.ref} a subtask of…` });
  await expect(other.getByRole('option', { name: new RegExp(`^${y.ref}`) })).toBeVisible();
  await expect(other.getByRole('option', { name: new RegExp(`^${x.ref}`) })).toHaveCount(0);
  await expect(other.getByRole('option', { name: new RegExp(`^${w.ref}`) })).toHaveCount(0);
  await other.getByRole('button', { name: 'Cancel' }).click();

  await openTaskPanel(page, list.id, x);
  const promoteRevision = (await readTask(api, x.id)).revision;
  await panelAction(page, 'Promote to task');
  const promote = page.getByRole('dialog', { name: `Promote ${x.ref} to task?` });
  const promoted = postResponse(page, '/parent');
  await promote.getByRole('button', { name: 'Promote to task' }).click();
  const promotedResponse = await promoted;
  expect(promotedResponse.status()).toBe(200);
  expect(requestBody(promotedResponse)).toEqual({ expectedRevision: promoteRevision, parentTaskId: null });
  await expect(page.getByText(`${x.ref} became a task in the list`, { exact: true })).toBeVisible();
  const xBack = await readTask(api, x.id);
  expect([xBack.parentTaskId, xBack.statusId, xBack.ref]).toEqual([null, list.statuses.todo, x.ref]);
  expect(listAt(await call(api, 'GET', `/tasks/${y.id}/subtasks`), 'items')).toHaveLength(0);
  await page.goto(`/lists/${list.id}`);
  await expect(taskRow(page, x.title)).toBeVisible();

  await openTaskPanel(page, list.id, y);
  await panelAction(page, 'Make subtask of…');
  const conflict = page.getByRole('dialog', { name: `Make ${y.ref} a subtask of…` });
  await expect(conflict).toBeVisible();
  const openedRevision = (await readTask(api, y.id)).revision;
  const newTitle = `Y new ${run}`;
  await updateTaskApi(api, y.id, openedRevision, { title: newTitle });
  await conflict.getByRole('option', { name: new RegExp(`^${z.ref}`) }).click();
  const refused = postResponse(page, '/parent');
  await conflict.getByRole('button', { name: 'Make subtask' }).click();
  const refusedResponse = await refused;
  expect(refusedResponse.status()).toBe(409);
  expect(requestBody(refusedResponse)).toEqual({ expectedRevision: openedRevision, parentTaskId: z.id });
  await expect(conflict.getByRole('alert')).toContainText(`${y.ref} changed while you were choosing. Open the task and try again.`);
  await expect(conflict).toBeVisible();
  const yAfter = await readTask(api, y.id);
  expect([yAfter.parentTaskId, yAfter.title]).toEqual([null, newTitle]);

  await openTaskPanel(page, list.id, x);
  await taskPanel(page).getByRole('tab', { name: 'Activity' }).click();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'changed parent task' })).toHaveCount(2);
});
