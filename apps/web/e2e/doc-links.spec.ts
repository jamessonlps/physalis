import { expect, test, type Locator, type Page } from '@playwright/test';

import { signIn, taskPanel, uniqueName } from './helpers.ts';
import { call, createListApi, createTaskApi, getResponse, openApi, openTaskPanel, postResponse, requestBody, textAt, toastWith, type Api } from './organize-api.ts';

interface ApiDoc {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
}

async function createDocApi(api: Api, title: string): Promise<ApiDoc> {
  const created = await call(api, 'POST', '/docs', { title, location: { kind: 'space', id: api.spaceId } });
  return { id: textAt(created, 'id'), ref: textAt(created, 'ref'), title };
}

function docsSection(panel: Locator): Locator {
  return panel.getByRole('region', { name: 'Docs', exact: true });
}

function docRow(section: Locator, ref: string): Locator {
  return section.locator('[data-slot="reference"]').filter({ hasText: ref });
}

function candidatesFor(page: Page, term: string): ReturnType<typeof getResponse> {
  return getResponse(page, '/mention-candidates', { q: term });
}

async function searchInDocPicker(page: Page, doc: ApiDoc): Promise<Locator> {
  await docsSection(taskPanel(page)).getByRole('button', { name: 'Link doc', exact: true }).click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search by title or ref') });
  const found = candidatesFor(page, doc.title);
  await picker.getByPlaceholder('Search by title or ref').fill(doc.title);
  expect((await found).status()).toBe(200);
  return picker;
}

test('[e2e:mention-doc-in-task] @ in the description opens the picker, the saved text shows the chip with the title, the "Docs" section lists the doc as "Mentioned here" without a reload, the doc lists the task under "Mentioned in" and erasing the mention takes the doc out', async ({ page }) => {
  test.setTimeout(120_000);
  const run = uniqueName('menc');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const task = await createTaskApi(api, list.id, `Paint ${run}`);
  const doc = await createDocApi(api, `Plan ${run}`);

  const panel = await openTaskPanel(page, list.id, task);
  await panel.getByRole('button', { name: 'Add a description in Markdown' }).click();
  const field = panel.getByRole('textbox', { name: 'Description in Markdown' });
  const found = candidatesFor(page, doc.title);
  await field.pressSequentially(`@${doc.title}`);
  expect((await found).status()).toBe(200);
  const option = page.getByRole('option').filter({ hasText: doc.title });
  await expect(option).toBeVisible();
  await field.press('Enter');
  await expect(field).toHaveValue(`${doc.ref} `);

  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.endsWith(`/tasks/${task.id}`));
  await panel.getByRole('button', { name: 'Save description' }).click();
  expect((await saved).status()).toBe(200);

  const section = docsSection(panel);
  await expect(docRow(section, doc.ref)).toContainText(doc.title, { timeout: 45_000 });
  await expect(docRow(section, doc.ref)).toContainText('Mentioned here');
  await expect(panel.getByRole('button', { name: `Open ${doc.ref}` })).toContainText(doc.title);

  const references = getResponse(page, '/references');
  await panel.getByRole('button', { name: `Open ${doc.ref}` }).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${doc.ref}$`));
  expect((await references).status()).toBe(200);
  await page.getByRole('button', { name: /^References/ }).click();
  const drawer = page.getByRole('dialog', { name: 'References' });
  await expect(drawer.getByRole('region', { name: 'Mentioned in', exact: true })).toContainText(task.title);

  const reopened = await openTaskPanel(page, list.id, task);
  await reopened.getByRole('button', { name: 'Edit' }).click();
  const editing = reopened.getByRole('textbox', { name: 'Description in Markdown' });
  await editing.fill('No mention.');
  const erased = page.waitForResponse((response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.endsWith(`/tasks/${task.id}`));
  await reopened.getByRole('button', { name: 'Save description' }).click();
  expect((await erased).status()).toBe(200);
  await expect(docRow(docsSection(reopened), doc.ref)).toHaveCount(0, { timeout: 45_000 });
  await expect(docsSection(reopened)).toContainText('No linked or mentioned docs.');
});

test('[e2e:link-doc-from-task] "Link doc" picks a doc and the row says "Linked"; the same doc shows as "Already linked"; the link survives a reload, "Unlink DOC-n" removes it, and the history says "linked doc" and "unlinked doc"', async ({ page }) => {
  test.setTimeout(120_000);
  const run = uniqueName('ligdoc');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const task = await createTaskApi(api, list.id, `Paint ${run}`);
  const doc = await createDocApi(api, `Budget ${run}`);

  const panel = await openTaskPanel(page, list.id, task);
  await expect(docsSection(panel)).toContainText('No linked or mentioned docs.');

  const picker = await searchInDocPicker(page, doc);
  const created = postResponse(page, `/tasks/${task.id}/docs`);
  await picker.getByRole('option').filter({ hasText: doc.title }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(requestBody(response)).toEqual({ docId: doc.id });
  await expect(toastWith(page, 'Doc linked', doc.ref)).toBeVisible();
  await expect(docRow(docsSection(panel), doc.ref)).toContainText('Linked');
  await expect(docRow(docsSection(panel), doc.ref)).toContainText(doc.title);

  const again = await searchInDocPicker(page, doc);
  const repeated = again.getByRole('option').filter({ hasText: doc.title });
  await expect(repeated).toContainText('Already linked');
  await expect(repeated).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(docRow(docsSection(taskPanel(page)), doc.ref)).toContainText('Linked');

  const removed = page.waitForResponse((item) => item.request().method() === 'DELETE' && new URL(item.url()).pathname.includes(`/tasks/${task.id}/docs/`));
  await taskPanel(page).getByRole('button', { name: `Unlink ${doc.ref}` }).click();
  expect((await removed).status()).toBe(200);
  await expect(toastWith(page, 'Doc unlinked', doc.ref)).toBeVisible();
  await expect(docRow(docsSection(taskPanel(page)), doc.ref)).toHaveCount(0);

  await taskPanel(page).getByRole('tab', { name: 'Activity' }).click();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'linked doc' }).filter({ hasText: doc.ref }).first()).toBeVisible();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'unlinked doc' }).filter({ hasText: doc.ref }).first()).toBeVisible();
});

test('[e2e:doc-references-panel] the "References" button shows the count and opens the three sections; "Link task" puts the task under "Linked tasks" and in its "Docs" section; "Unlink" takes it out; an archived doc has no button', async ({ page }) => {
  test.setTimeout(120_000);
  const run = uniqueName('refdoc');
  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const first = await createTaskApi(api, list.id, `Paint ${run}`);
  const second = await createTaskApi(api, list.id, `Sand ${run}`);
  const doc = await createDocApi(api, `Reference ${run}`);
  const archived = await createDocApi(api, `Archived ${run}`);
  await call(api, 'POST', `/tasks/${first.id}/docs`, { docId: doc.id });

  const loaded = getResponse(page, `/docs/${doc.ref}/references`);
  await page.goto(`/docs/${doc.ref}`);
  expect((await loaded).status()).toBe(200);
  const button = page.getByRole('button', { name: /^References/ });
  await expect(button).toContainText('1');
  await button.click();
  const drawer = page.getByRole('dialog', { name: 'References' });
  const linked = drawer.getByRole('region', { name: 'Linked tasks', exact: true });
  await expect(linked).toContainText(first.title);
  await expect(drawer.getByRole('region', { name: 'Mentioned in', exact: true })).toContainText('No task or doc mentions this doc.');
  await expect(drawer.getByRole('region', { name: 'Mentioned in this doc', exact: true })).toContainText("This doc doesn't mention tasks or docs.");

  await linked.getByRole('button', { name: 'Link task', exact: true }).click();
  const picker = page.getByRole('dialog').filter({ has: page.getByPlaceholder('Search by title or ref') });
  const found = candidatesFor(page, second.title);
  await picker.getByPlaceholder('Search by title or ref').fill(second.title);
  expect((await found).status()).toBe(200);
  const created = postResponse(page, `/tasks/${second.id}/docs`);
  await picker.getByRole('option').filter({ hasText: second.title }).click();
  expect((await created).status()).toBe(201);
  await expect(toastWith(page, 'Task linked', second.ref)).toBeVisible();
  await expect(linked).toContainText(second.title);

  await openTaskPanel(page, list.id, second);
  await expect(docRow(docsSection(taskPanel(page)), doc.ref)).toContainText('Linked');

  await page.goto(`/docs/${doc.ref}`);
  await page.getByRole('button', { name: /^References/ }).click();
  const reopened = page.getByRole('dialog', { name: 'References' }).getByRole('region', { name: 'Linked tasks', exact: true });
  await expect(reopened).toContainText(second.title);
  const removed = page.waitForResponse((item) => item.request().method() === 'DELETE' && new URL(item.url()).pathname.includes(`/tasks/${second.id}/docs/`));
  await reopened.getByRole('button', { name: `Unlink ${second.ref}` }).click();
  expect((await removed).status()).toBe(200);
  await expect(reopened).not.toContainText(second.title);
  await expect(reopened).toContainText(first.title);

  await call(api, 'POST', `/docs/${archived.ref}/archive`);
  await page.goto(`/docs/${archived.ref}`);
  await expect(page.getByText("This doc isn't available")).toBeVisible();
  await expect(page.getByRole('button', { name: /^References/ })).toHaveCount(0);
});
