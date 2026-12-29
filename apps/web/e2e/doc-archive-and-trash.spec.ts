import { expect, test, type Page, type Response } from '@playwright/test';

import { signIn, uniqueName } from './helpers.ts';
import { call, listAt, openApi, send, textAt, toastWith, type Api } from './organize-api.ts';

interface ApiDoc {
  readonly ref: string;
  readonly title: string;
}

async function createDocApi(api: Api, prefix: string): Promise<ApiDoc> {
  const title = uniqueName(prefix);
  const created = await call(api, 'POST', '/docs', { title, location: { kind: 'space', id: api.spaceId } });
  return { ref: textAt(created, 'ref'), title };
}

function docWrite(page: Page, method: 'POST' | 'DELETE', pathEnd: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === method && new URL(response.url()).pathname.endsWith(pathEnd));
}

function expectWrite(response: Response): void {
  expect(response.status()).toBe(200);
  expect(response.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(response.request().postData()).toBeNull();
}

async function trashedDocRefs(api: Api): Promise<string[]> {
  const body = await call(api, 'GET', '/trash?limit=100');
  return listAt(body, 'items').flatMap((item) => (textAt(item, 'kind') === 'doc' ? [textAt(item, 'doc', 'ref')] : []));
}

async function deleteFromDocPage(page: Page, doc: ApiDoc): Promise<Response> {
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: doc.title, level: 1 })).toBeVisible();
  await main.getByRole('button', { name: `More actions for ${doc.ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading', { name: 'Delete this doc?' })).toBeVisible();
  await expect(dialog.getByText('The doc goes to Trash and disappears after 30 days.', { exact: false })).toBeVisible();
  const deleted = docWrite(page, 'DELETE', `/docs/${doc.ref}`);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  const response = await deleted;
  expectWrite(response);
  await expect(page).toHaveURL(/\/docs$/);
  return response;
}

function trashRow(page: Page, title: string) {
  return page.locator('[data-slot="trash-row"]').filter({ hasText: title });
}

test('[e2e:doc-archive-and-trash] the person archives a doc through the sidebar and restores it from "Archived"; deletes another through the doc page, undoes it, restores it from the "Trash" and deletes it for good', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = await openApi(page);
  const archived = await createDocApi(api, 'Doc to archive');
  const trashed = await createDocApi(api, 'Doc to delete');
  await page.goto('/docs');
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });

  const archivedLink = sidebar.getByRole('link', { name: archived.title, exact: true });
  await expect(archivedLink).toBeVisible();
  await archivedLink.hover();
  const archiving = docWrite(page, 'POST', `/docs/${archived.ref}/archive`);
  await sidebar.getByRole('button', { name: `More actions for ${archived.ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  expectWrite(await archiving);
  await expect(archivedLink).toHaveCount(0);
  await expect(toastWith(page, 'Doc archived', archived.ref)).toBeVisible();
  expect((await send(api, 'GET', `/docs/${archived.ref}`)).status).toBe(404);

  await page.goto('/archived');
  await page.getByRole('tab', { name: /^Docs/ }).click();
  const archivedRow = page.locator('[data-slot="archived-doc-row"]').filter({ hasText: archived.title });
  await expect(archivedRow).toBeVisible();
  const restoring = docWrite(page, 'POST', `/docs/${archived.ref}/restore`);
  await page.getByRole('button', { name: `Restore ${archived.ref}`, exact: true }).click();
  expect((await restoring).status()).toBe(200);
  await expect(archivedRow).toHaveCount(0);
  await expect(sidebar.getByRole('link', { name: archived.title, exact: true })).toBeVisible();

  await page.goto(`/docs/${trashed.ref}`);
  await deleteFromDocPage(page, trashed);
  const trashedLink = sidebar.getByRole('link', { name: trashed.title, exact: true });
  await expect(trashedLink).toHaveCount(0);
  const notice = toastWith(page, 'Doc moved to Trash', trashed.ref);
  await expect(notice).toBeVisible();
  const undoing = docWrite(page, 'POST', `/docs/${trashed.ref}/restore-from-trash`);
  await notice.getByRole('button', { name: 'Undo', exact: true }).click();
  expectWrite(await undoing);
  await expect(toastWith(page, 'Deletion undone', trashed.ref)).toBeVisible();
  await expect(trashedLink).toBeVisible();

  await page.goto(`/docs/${trashed.ref}`);
  await deleteFromDocPage(page, trashed);
  await page.goto(`/docs/${trashed.ref}`);
  await expect(page.getByText("This doc isn't available", { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Trash', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Open Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
  const row = trashRow(page, trashed.title);
  await expect(row).toBeVisible();
  await expect(row.getByText(trashed.ref, { exact: true })).toBeVisible();
  await expect(row.getByText(/^Deleted by you on [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeVisible();
  const restoringFromTrash = docWrite(page, 'POST', `/docs/${trashed.ref}/restore-from-trash`);
  await row.getByRole('button', { name: `Restore ${trashed.ref}`, exact: true }).click();
  expectWrite(await restoringFromTrash);
  await expect(toastWith(page, `${trashed.ref} restored`)).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(trashedLink).toBeVisible();

  await trashedLink.hover();
  await sidebar.getByRole('button', { name: `More actions for ${trashed.ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const deletingAgain = docWrite(page, 'DELETE', `/docs/${trashed.ref}`);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  expectWrite(await deletingAgain);
  await expect(trashedLink).toHaveCount(0);
  await page.goto('/trash');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: `Delete ${trashed.ref} permanently`, exact: true }).click();
  const purging = docWrite(page, 'DELETE', `/trash/docs/${trashed.ref}`);
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete permanently', exact: true }).click();
  expectWrite(await purging);
  await expect(toastWith(page, `${trashed.ref} deleted permanently`)).toBeVisible();
  await expect(row).toHaveCount(0);

  expect(await trashedDocRefs(api)).not.toContain(trashed.ref);
  expect((await send(api, 'GET', `/docs/${trashed.ref}`)).status).toBe(404);
  expect((await send(api, 'POST', `/docs/${trashed.ref}/restore-from-trash`)).status).toBe(404);
  expect((await send(api, 'GET', `/docs/${archived.ref}`)).status).toBe(200);
});
