import { expect, test } from '@playwright/test';

import {
  Api,
  createAgentSession,
  createDoc,
  docContent,
  expectSaved,
  listAt,
  newKey,
  numberAt,
  openDocEditor,
  openVersionHistory,
  productSpace,
  recordAt,
  textAt,
  withMcp,
  signIn,
} from './docs-and-agents-helpers.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';

test('[e2e:collaboration-undoes-doc] ending and undoing the period archives the created doc and the empty space, takes the text appended to the old doc out again, and repeating the undo does not compensate again', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const oldDoc = await createDoc(api, { title: uniqueName('Old doc'), contentMd: "The person's text." });
  const spaceName = uniqueName('Agent space');
  const newTitle = uniqueName("The agent's doc");

  const newRef = await withMcp(agent.token, async (mcp) => {
    const space = await mcp.call('create_space', { name: spaceName, idempotencyKey: newKey() });
    const created = await mcp.call('create_doc', {
      title: newTitle,
      location: { kind: 'space', id: textAt(space, 'id') },
      contentMd: 'From the agent.',
      idempotencyKey: newKey(),
    });
    const ref = textAt(created, 'ref');
    const first = await mcp.call('append_to_doc', { doc: ref, contentMd: 'More from the agent.', idempotencyKey: newKey() });
    expect(first['status']).toBe('queued');
    const second = await mcp.call('append_to_doc', { doc: oldDoc.ref, contentMd: 'Appended to the old one.', idempotencyKey: newKey() });
    expect(second['status']).toBe('queued');
    return ref;
  });
  await expect.poll(() => docContent(api, oldDoc.ref)).toContain('Appended to the old one.');
  await expect.poll(() => docContent(api, newRef)).toContain('More from the agent.');

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });

  const archived = preview.getByRole('region', { name: 'Docs created in the period: will be archived' });
  await expect(archived.getByText(newRef, { exact: true })).toBeVisible();
  await expect(archived.getByText(newTitle)).toBeVisible();
  await expect(archived.getByText('Created in this period: will be archived, with its text.')).toBeVisible();
  const back = preview.getByRole('region', { name: 'Existing docs with text from the period: the text goes back to how it was' });
  await expect(back.getByText(oldDoc.ref, { exact: true })).toBeVisible();
  await expect(back.getByText('The text goes back to how it was before the period (1 passage).')).toBeVisible();
  const containers = preview.getByRole('region', { name: 'Spaces, folders and lists from the period that end up empty: will be archived' });
  await expect(containers.getByText(spaceName, { exact: true })).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 3 items' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  await page.goto('/docs');
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: oldDoc.title, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: newTitle, exact: true })).toHaveCount(0);
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  await expect(sidebar.getByRole('link', { name: oldDoc.title, exact: true })).toBeVisible();
  await expect(sidebar.getByText(newTitle)).toHaveCount(0);
  await expect(sidebar.getByText(spaceName)).toHaveCount(0);
  const gone = await api.get(await api.ws(`/docs/${newRef}`));
  expect(gone.status).toBe(404);
  expect(recordAt(gone.body, 'error')).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
  const old = await api.get(await api.ws(`/docs/${oldDoc.ref}`));
  expect(old.status).toBe(200);
  expect(textAt(old.body, 'contentMd')).toContain("The person's text.");
  await expect.poll(() => docContent(api, oldDoc.ref), { timeout: 20_000 }).not.toContain('Appended to the old one.');

  const again = await api.post(await api.ws(`/agent-sessions/${await agent.periodId()}/undo`), {});
  expect(again.status).toBe(200);
  expect(listAt(again.body, 'docs')).toEqual([]);
  expect(listAt(again.body, 'containers')).toEqual([]);
  expect(numberAt(again.body, 'alreadyUndone')).toBe(3);
  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();
});

test('[e2e:session-undo-restores-doc-text] the period undo brings back the text the agent wrote in an old doc, keeps the passage the person changed afterwards and the history says which period it undid', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const doc = await createDoc(api, { title: uniqueName('Revised doc'), contentMd: 'First.\n\nMiddle.\n\nLast.' });
  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Middle.');

  await withMcp(agent.token, async (mcp) => {
    const edited = await mcp.call('edit_doc', { doc: doc.ref, edits: [{ oldText: 'Middle.', newText: "Agent's middle." }], idempotencyKey: newKey() });
    expect(edited['status']).toBe('queued');
    const appended = await mcp.call('append_to_doc', { doc: doc.ref, contentMd: 'Appended by the agent.', idempotencyKey: newKey() });
    expect(appended['status']).toBe('queued');
  });
  await expect(editor).toContainText("Agent's middle.", { timeout: 15_000 });
  await expect(editor).toContainText('Appended by the agent.', { timeout: 15_000 });
  await expectSaved(page);

  await editor.locator('p').filter({ hasText: 'Appended by the agent.' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Revised by the person.');
  await expect(editor).toContainText('Appended by the agent. Revised by the person.');
  await expectSaved(page);

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const back = preview.getByRole('region', { name: 'Existing docs with text from the period: the text goes back to how it was' });
  await expect(back.getByText(doc.ref, { exact: true })).toBeVisible();
  await expect(back.getByText('The text goes back to how it was before the period (1 passage).')).toBeVisible();
  const kept = preview.getByRole('region', { name: 'Doc passages changed after the period: stay as they are' });
  await expect(kept.getByText('1 passage changed after the period stays as it is.')).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 1 item' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByText(/The docs' text goes back in a moment/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  await expect.poll(() => docContent(api, doc.ref), { timeout: 20_000 }).not.toContain("Agent's middle.");
  const reopened = await openDocEditor(page, doc.ref, doc.title);
  await expect(reopened).toContainText('Middle.');
  await expect(reopened).not.toContainText("Agent's middle.");
  await expect(reopened).toContainText('Appended by the agent. Revised by the person.');
  const panel = await openVersionHistory(page, doc.ref);
  await expect(panel.getByText(`Undid the work period of ${agent.sessionName}`).first()).toBeVisible();
});

test('[e2e:restore-doc-by-screen] the doc that the undo archived comes back through the "Docs" tab of "Archived", with its text, to the lists, the sidebar, the search and the editor', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const space = await productSpace(api);
  const agent = await createAgentSession(api);
  const title = uniqueName('Report from the agent');
  const text = "Agent's text that needs to survive the archiving.";
  const withoutAccents = title.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

  const created = await withMcp(agent.token, (mcp) =>
    mcp.call('create_doc', { title, location: { kind: 'space', id: space.id }, contentMd: text, idempotencyKey: newKey() }),
  );
  const ref = textAt(created, 'ref');
  const docId = textAt(created, 'id');
  const foundInSearch = async (): Promise<string[]> => {
    const reply = await api.get(await api.ws(`/search?q=${ref}&limit=20`));
    return listAt(reply.body, 'items').map((item) => textAt(item, 'id'));
  };
  expect(await foundInSearch()).toContain(docId);

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  await expect(preview.getByRole('region', { name: 'Docs created in the period: will be archived' }).getByText(ref, { exact: true })).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 1 item' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();
  await page.goto('/docs');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Docs', level: 1 })).toBeVisible();
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  expect(await foundInSearch()).not.toContain(docId);
  expect((await api.get(await api.ws(`/docs/${ref}`))).status).toBe(404);

  await page.goto('/archived');
  await page.getByRole('tab', { name: /^Docs/ }).click();
  const row = page.locator('[data-slot="archived-doc-row"]').filter({ hasText: title });
  await expect(row).toBeVisible();
  await expect(row.getByText(ref, { exact: true })).toBeVisible();
  await expect(row.getByText(title, { exact: true })).toBeVisible();
  await expect(row.getByText(space.name, { exact: true })).toBeVisible();
  await expect(row.getByText(/^Archived on [A-Z][a-z]{2} \d{1,2}, \d{4}/)).toContainText('by you');

  const search = page.getByRole('textbox', { name: 'Search archived docs' });
  await search.fill('zzz-nothing-like-this');
  await expect(page.getByText('No archived docs match this text', { exact: true })).toBeVisible();
  const bySearch = page.waitForResponse((response) => response.request().method() === 'GET' && response.url().includes('/archived-docs') && response.url().includes('q=') && !response.url().includes('zzz'));
  await search.fill(withoutAccents);
  expect((await bySearch).status()).toBe(200);
  await expect(row).toBeVisible();
  await expect(page.locator('[data-slot="archived-doc-row"]')).toHaveCount(1);

  const restored = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/docs/${ref}/restore`));
  await page.getByRole('button', { name: `Restore ${ref}` }).click();
  const response = await restored;
  expect(response.status()).toBe(200);
  expect(response.request().postData()).toBeNull();
  expect(await response.json()).toEqual({ id: docId, ref, revision: 2 });
  await expect(page.getByText(`${ref} restored`, { exact: true })).toBeVisible();
  await expect(page.getByText(new RegExp(`^Went back to .*${space.name}\\.$`))).toBeVisible();
  await expect(row).toHaveCount(0);

  await page.goto('/docs');
  await expect(page.getByRole('main').getByRole('link', { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: title, exact: true })).toBeVisible();
  expect(await foundInSearch()).toContain(docId);
  const editor = await openDocEditor(page, ref, title);
  await expect(editor).toContainText(text);
  const reopened = await api.get(await api.ws(`/docs/${ref}`));
  expect(reopened.status).toBe(200);
  expect(textAt(reopened.body, 'contentMd')).toContain(text);

  const again = await api.post(await api.ws(`/docs/${ref}/restore`));
  expect(again.status).toBe(422);
  expect(recordAt(again.body, 'error')).toMatchObject({ code: 'validation', details: { issues: [{ path: ['doc'], code: 'not_archived' }] } });
  expect(numberAt((await api.get(await api.ws(`/docs/${ref}`))).body, 'revision')).toBeGreaterThanOrEqual(2);
});
