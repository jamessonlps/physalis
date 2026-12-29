import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  call,
  makeField,
  makeList,
  makeTask,
  numberAt,
  optionId,
  setFieldValue,
  valueAt,
  workspaceOf,
} from './fields-and-views-kit.ts';
import { signIn, taskPanel, uniqueName } from './helpers.ts';

function fieldRow(page: Page, name: string): Locator {
  return page.getByRole('list', { name: 'Custom fields', exact: true }).getByRole('listitem').filter({ hasText: name }).first();
}

function isFieldsWrite(method: string, response: { request: () => { method: () => string }; url: () => string }): boolean {
  return response.request().method() === method && /\/workspaces\/[^/]+\/fields(\/[^/]+)?$/.test(response.url());
}

function isFieldValuesWrite(response: { request: () => { method: () => string }; url: () => string }): boolean {
  return response.request().method() === 'PATCH' && /\/tasks\/[^/]+\/fields$/.test(response.url());
}

async function openTask(page: Page, listId: string, ref: string): Promise<Locator> {
  await page.goto(`/lists/${listId}?task=${ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { level: 2 })).toBeVisible();
  return panel;
}

function valueButton(scope: Locator, field: string, shown: string): Locator {
  return scope.getByRole('button', { name: `${field}: ${shown}`, exact: true });
}

test('[e2e:fields-configure] creates a dropdown in "Settings", reloads, edits (locked type, removed option, another list) and deletes', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const run = uniqueName('urg');
  const listA = await makeList(page, workspaceId, 'field A');
  const listB = await makeList(page, workspaceId, 'field B');
  const name = `urgency ${run}`;
  const renamed = `priority ${run}`;

  await page.goto('/settings/fields');
  await expect(page.getByRole('heading', { name: 'Custom fields', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'New field' }).click();
  const dialog = page.getByRole('dialog', { name: 'New custom field' });
  await dialog.getByLabel('Field name').fill(name);
  await expect(dialog.getByRole('combobox', { name: 'Type' })).toHaveText('Dropdown');
  for (const option of ['High', 'Medium']) {
    await dialog.getByRole('textbox', { name: 'New option' }).fill(option);
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('textbox', { name: `Name of option ${option}` })).toBeVisible();
  }
  await dialog.getByRole('checkbox', { name: listA.name }).click();
  const created = page.waitForResponse((response) => isFieldsWrite('POST', response));
  await dialog.getByRole('button', { name: 'Create field' }).click();
  expect((await created).status()).toBe(201);
  await expect(page.getByText('Field created', { exact: true })).toBeVisible();

  const expectCreated = async (): Promise<void> => {
    const row = fieldRow(page, name);
    await expect(row.getByRole('list', { name: `Options of ${name}` }).getByRole('listitem')).toHaveText(['High', 'Medium']);
    await expect(row).toContainText(`Active in ${listA.name}.`);
    await expect(row).toContainText('No task has a value.');
  };
  await expectCreated();

  await page.reload();
  await expectCreated();

  await fieldRow(page, name).getByRole('button', { name: 'Edit' }).click();
  const editor = page.getByRole('dialog', { name: `Edit the field ${name}` });
  await expect(editor.getByRole('combobox', { name: 'Type' })).toBeDisabled();
  await expect(editor.getByText("The type doesn't change once created, so values aren't lost.")).toBeVisible();
  await editor.getByLabel('Field name').fill(renamed);
  await editor.getByRole('button', { name: 'Delete the option Medium' }).click();
  await editor.getByRole('checkbox', { name: listA.name }).click();
  await editor.getByRole('checkbox', { name: listB.name }).click();
  const updated = page.waitForResponse((response) => isFieldsWrite('PATCH', response));
  await editor.getByRole('button', { name: 'Save field' }).click();
  const updateResponse = await updated;
  expect(updateResponse.status()).toBe(200);
  expect(valueAt(await updateResponse.json(), 'type')).toBe('dropdown');
  await expect(page.getByText('Field saved', { exact: true })).toBeVisible();

  const expectEdited = async (): Promise<void> => {
    const row = fieldRow(page, renamed);
    await expect(row.getByRole('list', { name: `Options of ${renamed}` }).getByRole('listitem')).toHaveText(['High']);
    await expect(row).toContainText(`Active in ${listB.name}.`);
    await expect(row).not.toContainText(listA.name);
    await expect(page.getByRole('list', { name: 'Custom fields', exact: true }).getByText(name, { exact: true })).toHaveCount(0);
  };
  await expectEdited();

  await page.reload();
  await expectEdited();

  await fieldRow(page, renamed).getByRole('button', { name: `Delete the field ${renamed}`, exact: true }).click();
  const deleted = page.waitForResponse((response) => isFieldsWrite('DELETE', response));
  await page.getByRole('button', { name: 'Delete field', exact: true }).click();
  expect((await deleted).status()).toBe(200);
  await expect(page.getByText('Field deleted', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Custom fields', exact: true }).getByText(renamed, { exact: true })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Custom fields', level: 1 })).toBeVisible();
  await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
});

test('[e2e:duplicate-field-name] the second tab creates the name (in uppercase) that the first one just created and gets 422, creating nothing', async ({ context, page }) => {
  const name = uniqueName('dupfield');
  await signIn(page);
  await page.goto('/settings/fields');
  await expect(page.getByRole('heading', { name: 'Custom fields', level: 1 })).toBeVisible();

  const second = await context.newPage();
  await second.route('**/api/events', () => undefined);
  await second.goto('/settings/fields');
  await expect(second.getByRole('heading', { name: 'Custom fields', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'New field' }).click();
  const first = page.getByRole('dialog', { name: 'New custom field' });
  await first.getByLabel('Field name').fill(name);
  await first.getByRole('textbox', { name: 'New option' }).fill('Only one');
  await page.keyboard.press('Enter');
  await first.getByRole('button', { name: 'Create field' }).click();
  await expect(page.getByText('Field created', { exact: true })).toBeVisible();

  await second.getByRole('button', { name: 'New field' }).click();
  const other = second.getByRole('dialog', { name: 'New custom field' });
  await other.getByLabel('Field name').fill(name.toUpperCase());
  await other.getByRole('textbox', { name: 'New option' }).fill('Other');
  await second.keyboard.press('Enter');
  const refused = second.waitForResponse((response) => isFieldsWrite('POST', response));
  await other.getByRole('button', { name: 'Create field' }).click();
  expect((await refused).status()).toBe(422);
  await expect(second.getByText("The field wasn't saved")).toBeVisible();
  await expect(second.getByText('A field with this name already exists. Nothing was changed.')).toBeVisible();

  await second.reload();
  const rows = second.getByRole('list', { name: 'Custom fields', exact: true }).getByRole('listitem').filter({ hasText: new RegExp(name, 'i') });
  await expect(rows.filter({ has: second.getByRole('list', { name: new RegExp(`^Options of ${name}$`, 'i') }) })).toHaveCount(1);
  await expect(fieldRow(second, name).getByRole('list', { name: `Options of ${name}` }).getByRole('listitem')).toHaveText(['Only one']);
  await expect(second.getByText(name.toUpperCase(), { exact: true })).toHaveCount(0);
});

test('[e2e:field-value] saves text, number, date and dropdown in the panel, reloads, clears one and the activity brings one entry per write, with the revision intact', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'values');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task with values') });
  const text = await makeField(page, workspaceId, uniqueName('Client'), 'text', [list.listId]);
  const number = await makeField(page, workspaceId, uniqueName('Effort'), 'number', [list.listId]);
  const date = await makeField(page, workspaceId, uniqueName('Delivery'), 'date', [list.listId]);
  const level = await makeField(page, workspaceId, uniqueName('Level'), 'dropdown', [list.listId], ['Lowest', 'Highest']);
  const revisionBefore = numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}`), 'revision');

  const panel = await openTask(page, list.listId, task.ref);
  await expect(panel.getByRole('heading', { name: 'Fields', level: 3 })).toBeVisible();
  for (const field of [text, number, date, level]) await expect(valueButton(panel, field.name, 'empty')).toBeVisible();

  const saved = async (): Promise<void> => {
    const response = await page.waitForResponse(isFieldValuesWrite);
    expect(response.status()).toBe(200);
  };

  let written = saved();
  await valueButton(panel, text.name, 'empty').click();
  await page.getByLabel(text.name, { exact: true }).fill('Acme');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await written;
  await expect(valueButton(panel, text.name, 'Acme')).toBeVisible();

  written = saved();
  await valueButton(panel, number.name, 'empty').click();
  await page.getByLabel(number.name, { exact: true }).fill('12.5');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await written;
  await expect(valueButton(panel, number.name, '12.5')).toBeVisible();

  written = saved();
  await valueButton(panel, date.name, 'empty').click();
  await page.getByRole('textbox', { name: date.name, exact: true }).fill('Nov 16, 2026');
  await page.keyboard.press('Enter');
  await written;
  await expect(valueButton(panel, date.name, 'Nov 16, 2026')).toBeVisible();

  written = saved();
  await valueButton(panel, level.name, 'empty').click();
  await page.getByRole('option', { name: 'Highest' }).click();
  await written;
  await expect(valueButton(panel, level.name, 'Highest')).toBeVisible();

  const panelAfterReload = await openTask(page, list.listId, task.ref);
  for (const [field, shown] of [[text, 'Acme'], [number, '12.5'], [date, 'Nov 16, 2026'], [level, 'Highest']] as const) {
    await expect(valueButton(panelAfterReload, field.name, shown)).toBeVisible();
  }
  const stored = await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}/fields`);
  expect(valueAt(stored, 'fields', text.id)).toBe('Acme');
  expect(valueAt(stored, 'fields', number.id)).toBe(12.5);
  expect(valueAt(stored, 'fields', date.id)).toBe('2026-11-16');
  expect(valueAt(stored, 'fields', level.id)).toBe(optionId(level, 'Highest'));

  written = saved();
  await valueButton(panelAfterReload, text.name, 'Acme').click();
  await page.getByLabel(text.name, { exact: true }).fill('');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await written;
  await expect(valueButton(panelAfterReload, text.name, 'empty')).toBeVisible();
  await expect(valueButton(panelAfterReload, number.name, '12.5')).toBeVisible();
  await expect(valueButton(panelAfterReload, date.name, 'Nov 16, 2026')).toBeVisible();
  await expect(valueButton(panelAfterReload, level.name, 'Highest')).toBeVisible();

  const history = (await openTask(page, list.listId, task.ref)).locator('[data-slot="comment-thread"] ol > li').filter({ hasText: 'changed field' });
  await expect(history).toHaveCount(5);
  const expected: [string, string, string][] = [
    [text.name, 'Acme', 'empty'],
    [level.name, 'empty', 'Highest'],
    [date.name, 'empty', 'Nov 16, 2026'],
    [number.name, 'empty', '12.5'],
    [text.name, 'empty', 'Acme'],
  ];
  for (const [index, [field, from, to]] of expected.entries()) {
    await expect(history.nth(index)).toContainText(`changed field ${field} from ${from} to ${to}`);
  }
  const revisionAfter = numberAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}`), 'revision');
  expect(revisionAfter).toBe(revisionBefore);
  await expect(page.getByText("Couldn't", { exact: false })).toHaveCount(0);
});

test('[e2e:fields-list-board] the List has the field’s column and edits through the cell (only PATCH on .../fields); the Board shows the chosen field on the card', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'columns');
  const taskA = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task A') });
  const taskB = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task B') });
  const client = await makeField(page, workspaceId, uniqueName('Client'), 'text', [list.listId]);
  const level = await makeField(page, workspaceId, uniqueName('Level'), 'dropdown', [list.listId], ['Highest']);
  await setFieldValue(page, workspaceId, taskA, client.id, 'Acme');
  await setFieldValue(page, workspaceId, taskA, level.id, optionId(level, 'Highest'));

  const rowOf = (task: { title: string }): Locator =>
    page.locator('[data-slot="task-row"]').filter({ has: page.getByRole('button', { name: task.title, exact: true }) });

  await page.goto(`/lists/${list.listId}`);
  await expect(valueButton(rowOf(taskA), client.name, 'Acme')).toBeVisible();
  await expect(valueButton(rowOf(taskA), level.name, 'Highest')).toBeVisible();
  await expect(valueButton(rowOf(taskB), client.name, 'empty')).toHaveText('–');
  await expect(valueButton(rowOf(taskB), level.name, 'empty')).toHaveText('–');

  const taskPatches: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && /\/tasks\/[^/]+$/.test(request.url())) taskPatches.push(request.url());
  });
  const written = page.waitForResponse(isFieldValuesWrite);
  await valueButton(rowOf(taskB), client.name, 'empty').click();
  await page.getByLabel(client.name, { exact: true }).fill('Globex');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  const response = await written;
  expect(response.status()).toBe(200);
  expect(response.url()).toContain(`/tasks/${taskB.id}/fields`);
  await expect(valueButton(rowOf(taskB), client.name, 'Globex')).toBeVisible();
  expect(taskPatches).toEqual([]);

  await page.reload();
  await expect(valueButton(rowOf(taskB), client.name, 'Globex')).toBeVisible();
  await expect(valueButton(rowOf(taskA), client.name, 'Acme')).toBeVisible();
  await expect(valueButton(rowOf(taskA), level.name, 'Highest')).toBeVisible();

  await page.goto(`/lists/${list.listId}/board`);
  await page.getByRole('button', { name: 'Card fields' }).click();
  await page.getByRole('checkbox', { name: client.name }).click();
  await page.keyboard.press('Escape');
  const cardOf = (task: { title: string }): Locator => page.locator('[data-slot="board-card"]').filter({ hasText: task.title });
  await expect(cardOf(taskA).locator('dl')).toContainText('Acme');
  await expect(cardOf(taskB).locator('dl')).toContainText('Globex');
  await expect(cardOf(taskA).locator('dl')).not.toContainText(level.name);
  await expect(cardOf(taskA).locator('dl dt')).toHaveText([client.name]);
});

test('[e2e:inactive-field-hidden] deactivating the field in the list hides the column and the panel (GET .../fields returns {}); reactivating brings the value back', async ({ page }) => {
  await signIn(page);
  const workspaceId = await workspaceOf(page);
  const list = await makeList(page, workspaceId, 'inactive');
  const task = await makeTask(page, workspaceId, list.listId, { title: uniqueName('Task of the inactive field') });
  const client = await makeField(page, workspaceId, uniqueName('Client'), 'text', [list.listId]);
  await setFieldValue(page, workspaceId, task, client.id, 'Acme');
  const errors: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${String(response.status())} ${response.url()}`);
  });
  const activityBefore = listLength(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}/activity`));

  await page.goto(`/lists/${list.listId}`);
  const row = page.locator('[data-slot="task-row"]').filter({ has: page.getByRole('button', { name: task.title, exact: true }) });
  await expect(valueButton(row, client.name, 'Acme')).toBeVisible();
  const panel = await openTask(page, list.listId, task.ref);
  await expect(panel.getByRole('heading', { name: 'Fields', level: 3 })).toBeVisible();
  await expect(valueButton(panel, client.name, 'Acme')).toBeVisible();

  const setActive = async (active: boolean): Promise<void> => {
    await page.goto('/settings/fields');
    await fieldRow(page, client.name).getByRole('button', { name: 'Edit' }).click();
    const editor = page.getByRole('dialog', { name: `Edit the field ${client.name}` });
    const checkbox = editor.getByRole('checkbox', { name: list.name });
    if (active) await expect(checkbox).not.toBeChecked();
    else await expect(checkbox).toBeChecked();
    await checkbox.click();
    const updated = page.waitForResponse((response) => isFieldsWrite('PATCH', response));
    await editor.getByRole('button', { name: 'Save field' }).click();
    expect((await updated).status()).toBe(200);
    await expect(page.getByText('Field saved', { exact: true })).toBeVisible();
  };
  await setActive(false);

  await page.goto(`/lists/${list.listId}`);
  await expect(row).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(`^${client.name}: `) })).toHaveCount(0);
  const panelWithoutField = await openTask(page, list.listId, task.ref);
  await expect(panelWithoutField.getByRole('heading', { name: 'Fields', level: 3 })).toHaveCount(0);
  const hidden = await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}/fields`);
  expect(valueAt(hidden, 'fields')).toEqual({});

  await setActive(true);

  await page.goto(`/lists/${list.listId}`);
  await expect(valueButton(row, client.name, 'Acme')).toBeVisible();
  const panelAgain = await openTask(page, list.listId, task.ref);
  await expect(panelAgain.getByRole('heading', { name: 'Fields', level: 3 })).toBeVisible();
  await expect(valueButton(panelAgain, client.name, 'Acme')).toBeVisible();
  expect(valueAt(await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}/fields`), 'fields', client.id)).toBe('Acme');

  expect(errors).toEqual([]);
  const activityAfter = await call(page, 'GET', `/workspaces/${workspaceId}/tasks/${task.ref}/activity`);
  expect(listLength(activityAfter)).toBe(activityBefore);
});

function listLength(body: unknown): number {
  const items = valueAt(body, 'items');
  if (!Array.isArray(items)) throw new Error('the response does not carry items');
  return items.length;
}
