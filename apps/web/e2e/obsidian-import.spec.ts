import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  Api,
  connectMcp,
  createAgentSession,
  createDoc,
  createListApi,
  docEditor,
  isRecord,
  listAt,
  newKey,
  numberAt,
  periodTotals,
  productSpace,
  rawAt,
  readDoc,
  recordAt,
  textAt,
  withMcp,
  type Fields,
  type McpSession,
  signIn,
} from './docs-and-agents-helpers.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';

const SLOW = { timeout: 30_000 };

function sourceOf(vault: string, path: string): Fields {
  return { system: 'obsidian', account: vault, externalId: path };
}

interface NoteInput {
  readonly importId: string;
  readonly path: string;
  readonly title: string;
  readonly kind: 'doc' | 'task';
}

async function importDoc(mcp: McpSession, vault: string, note: NoteInput, extra: { contentMd: string; location: unknown; tags?: string[]; unresolvedLinks?: string[]; key?: string }): Promise<Fields> {
  const created = await mcp.call('create_doc', {
    title: note.title,
    location: extra.location,
    contentMd: extra.contentMd,
    source: sourceOf(vault, note.path),
    ...(extra.tags === undefined ? {} : { tags: extra.tags }),
    idempotencyKey: extra.key ?? newKey(),
  });
  await mcp.call('record_import_note', {
    importId: note.importId,
    path: note.path,
    title: note.title,
    kind: 'doc',
    status: 'imported',
    ref: textAt(created, 'ref'),
    ...(extra.tags === undefined ? {} : { tags: extra.tags }),
    ...(extra.unresolvedLinks === undefined ? {} : { unresolvedLinks: extra.unresolvedLinks }),
    idempotencyKey: newKey(),
  });
  return created;
}

async function importTask(mcp: McpSession, vault: string, note: NoteInput, extra: { listId: string; tags?: string[]; key?: string }): Promise<Fields> {
  const created = await mcp.call('create_task', {
    listId: extra.listId,
    title: note.title,
    source: sourceOf(vault, note.path),
    ...(extra.tags === undefined ? {} : { tags: extra.tags }),
    idempotencyKey: extra.key ?? newKey(),
  });
  await mcp.call('record_import_note', {
    importId: note.importId,
    path: note.path,
    title: note.title,
    kind: 'task',
    status: 'imported',
    ref: textAt(created, 'ref'),
    ...(extra.tags === undefined ? {} : { tags: extra.tags }),
    idempotencyKey: newKey(),
  });
  return created;
}

function noteRow(page: Page, title: string): Locator {
  return page.locator('[data-slot="import-note"]').filter({ hasText: title });
}

async function latestImport(api: Api): Promise<unknown> {
  const reply = await api.get(await api.ws('/imports/latest'));
  expect(reply.status).toBe(200);
  return recordAt(reply.body, 'job');
}

test('[e2e:import-docs] the agent imports notes through MCP and the screen shows the progress, the imported ones with their source, the failure with its reason and the links with no target, with no raw content in the API', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const api = new Api(page.request);
  const space = await productSpace(api);
  const listName = uniqueName('List of the import');
  const listId = await createListApi(api, space.id, listName);
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const vault = uniqueName('Vault');
  const linked = await createDoc(api, { title: `v1 plan ${suffix}`, contentMd: 'Link target.' });
  const missing = `Note that does not exist ${suffix}`;
  const rawMarker = `raw-content-${suffix}`;
  const agent = await createAgentSession(api);

  const mcp = await connectMcp(agent.token, 'e2e-import-obsidian');
  try {
    const begun = await mcp.call('begin_import', { vault, total: 4, idempotencyKey: newKey() });
    const importId = textAt(begun, 'importId');
    const docNote = { importId, path: 'Projects/Plan.md', title: 'Project plan', kind: 'doc' } as const;
    const doc = await importDoc(mcp, vault, docNote, {
      contentMd: `See [[${linked.title}]] and [[${missing}]].`,
      location: { kind: 'space', id: space.id },
      tags: ['obsidian', 'plan'],
      unresolvedLinks: [linked.title, missing],
    });
    const taskNote = { importId, path: 'Projects/Pending.md', title: 'Review the contract', kind: 'task' } as const;
    const task = await importTask(mcp, vault, taskNote, { listId, tags: ['obsidian'] });
    const failure = await mcp.call('record_import_note', {
      importId,
      path: 'Studies/Big.md',
      title: 'Course notes',
      kind: 'doc',
      status: 'failed',
      errorCode: 'doc_too_large',
      rawContent: `# Course\n\n${rawMarker}`,
      location: { kind: 'space', id: space.id },
      idempotencyKey: newKey(),
    });
    expect(failure['status']).toBe('failed');

    await page.goto('/imports/obsidian');
    const card = page.getByRole('region', { name: 'Import progress' });
    await expect(card).toContainText(agent.agentName, SLOW);
    await expect(card).toContainText(`is importing the vault ${vault} through connection ${agent.sessionName}`);
    await expect(card).toContainText('Importing: 3 of 4 notes');
    await expect(card).not.toContainText('Finished on');

    const finished = await mcp.call('finish_import', { importId, idempotencyKey: newKey() });
    expect(finished).toMatchObject({ imported: 2, failed: 1, unresolvedLinks: 1 });
    await expect(card).toContainText(/Finished on /, SLOW);
    await expect(card).toContainText('2 imported');
    await expect(card).toContainText('1 failed');
    await expect(card).toContainText('1 unresolved link');
    await expect(card).not.toContainText('Importing:');

    const docRow = noteRow(page, 'Project plan');
    await expect(docRow).toContainText('Projects/Plan.md');
    await expect(docRow).toContainText(`Doc in ${space.name}`);
    await expect(docRow).toContainText('#obsidian #plan');
    await expect(docRow).toContainText('1 unresolved link');
    const taskRow = noteRow(page, 'Review the contract');
    await expect(taskRow).toContainText('Projects/Pending.md');
    await expect(taskRow).toContainText(`Task in ${space.name} › ${listName}`);

    const failedRow = noteRow(page, 'Course notes');
    await expect(failedRow).toContainText('Studies/Big.md');
    await expect(failedRow).toContainText('The note is over the 1 MB limit per doc. The note stays only in the vault.');
    await expect(page.getByText("1 note wasn't imported", { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry all' })).toBeVisible();

    const links = page.locator('[data-slot="unresolved-link"]');
    await expect(links).toHaveCount(1);
    await expect(links.first()).toContainText(`[[${missing}]]`);
    await expect(links.first()).toContainText('Project plan');
    await expect(links.first()).toContainText('Projects/Plan.md');

    await expect(taskRow.getByRole('link', { name: 'Review the contract' })).toHaveAttribute('href', new RegExp(`/tasks/${textAt(task, 'ref')}$`));
    await docRow.getByRole('link', { name: 'Project plan' }).click();
    await expect(page).toHaveURL(new RegExp(`/docs/${textAt(doc, 'ref')}$`));
    await expect(docEditor(page, 'Project plan')).toContainText('See');
    await page.goBack();
    await expect(card).toBeVisible();

    const job = await latestImport(api);
    expect(textAt(job, 'id')).toBe(importId);
    expect(rawAt(job, 'finishedAt')).not.toBeNull();
    const notes = listAt(job, 'notes');
    expect(notes).toHaveLength(3);
    const byTitle = (title: string): unknown => notes.find((note) => textAt(note, 'title') === title);
    expect(textAt(byTitle('Project plan'), 'targetRef')).toBe(textAt(doc, 'ref'));
    expect(textAt(byTitle('Review the contract'), 'targetRef')).toBe(textAt(task, 'ref'));
    expect(textAt(byTitle('Course notes'), 'errorCode')).toBe('doc_too_large');
    expect(rawAt(byTitle('Course notes'), 'targetRef')).toBeNull();
    expect(JSON.stringify(job)).not.toMatch(/rawContent|raw_content/);
    expect(JSON.stringify(job)).not.toContain(rawMarker);
    expect(listAt(job, 'unresolvedLinks')).toHaveLength(1);

    expect(await periodTotals(api, await agent.periodId())).toMatchObject({ create_doc: 1, create_task: 1 });
    expect(numberAt(job, 'total')).toBe(4);
  } finally {
    await mcp.close();
  }
});

test('[e2e:import-retry] "Try again" and "Retry all" import through the worker, and the note above 1 MB stays failed with the same reason', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const api = new Api(page.request);
  const space = await productSpace(api);
  const listName = uniqueName('List of the bills');
  const listId = await createListApi(api, space.id, listName);
  const vault = uniqueName('Vault');
  const agent = await createAgentSession(api);
  const location = { kind: 'space', id: space.id };

  await withMcp(agent.token, async (mcp) => {
    const begun = await mcp.call('begin_import', { vault, total: 4, idempotencyKey: newKey() });
    const importId = textAt(begun, 'importId');
    const failed = (input: Fields): Promise<Fields> => mcp.call('record_import_note', { importId, status: 'failed', idempotencyKey: newKey(), ...input });
    await failed({ path: 'Home/Renovation.md', title: 'Renovation plan', kind: 'doc', errorCode: 'quota_exhausted', rawContent: '# Renovation\n\nPaint the living room.', location, tags: ['home'] });
    await failed({ path: 'Home/Shopping.md', title: 'Shopping list', kind: 'doc', errorCode: 'quota_exhausted', rawContent: '# Shopping\n\nMilk and bread.', location, tags: ['home'] });
    await failed({ path: 'Home/Bills.md', title: 'Monthly bills', kind: 'task', errorCode: 'quota_exhausted', rawContent: 'Pay the electricity bill.', location: { kind: 'list', id: listId } });
    await failed({ path: 'Studies/Big.md', title: 'Course notes', kind: 'doc', errorCode: 'doc_too_large', location });
    await mcp.call('finish_import', { importId, idempotencyKey: newKey() });
  });

  await page.goto('/imports/obsidian');
  await expect(page.getByText("4 notes weren't imported", { exact: true })).toBeVisible(SLOW);
  for (const title of ['Renovation plan', 'Shopping list', 'Monthly bills', 'Course notes']) await expect(noteRow(page, title)).toContainText('stays only in the vault');

  const beforeRetry = await latestImport(api);
  const notesBefore = listAt(beforeRetry, 'notes');
  expect(notesBefore).toHaveLength(4);
  for (const note of notesBefore) {
    expect(textAt(note, 'status')).toBe('failed');
    expect(numberAt(note, 'attempts')).toBe(0);
    expect(isRecord(note) && ('rawContent' in note || 'raw_content' in note)).toBe(false);
  }
  expect(JSON.stringify(beforeRetry)).not.toMatch(/rawContent|raw_content|Paint the living room|Milk and bread|Pay the electricity bill/);

  await noteRow(page, 'Renovation plan').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Note imported', { exact: true })).toBeVisible(SLOW);
  const renovation = noteRow(page, 'Renovation plan');
  await expect(renovation).toHaveAttribute('data-status', 'imported', SLOW);
  await expect(renovation).toContainText('Home/Renovation.md');
  await expect(renovation).toContainText(`Doc in ${space.name}`);
  await expect(renovation).toContainText('#home');
  await expect(page.getByText("3 notes weren't imported", { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Retry all' }).click();
  await expect(page.getByText('2 imported, 1 still failing', { exact: true })).toBeVisible(SLOW);
  await expect(noteRow(page, 'Shopping list')).toHaveAttribute('data-status', 'imported', SLOW);
  const bills = noteRow(page, 'Monthly bills');
  await expect(bills).toHaveAttribute('data-status', 'imported', SLOW);
  await expect(bills).toContainText(`Task in ${space.name} › ${listName}`);
  await expect(page.getByText("1 note wasn't imported", { exact: true })).toBeVisible();
  const large = noteRow(page, 'Course notes');
  await expect(large).toHaveAttribute('data-status', 'failed');
  await expect(large).toContainText('The note is over the 1 MB limit per doc. The note stays only in the vault.');
  await expect(page.getByRole('button', { name: 'Retry all' })).toBeVisible();
  const afterAll = await latestImport(api);
  const notesAfterAll = listAt(afterAll, 'notes');
  const noteOf = (title: string): unknown => notesAfterAll.find((note) => textAt(note, 'title') === title);
  for (const title of ['Renovation plan', 'Shopping list', 'Monthly bills']) {
    expect(textAt(noteOf(title), 'status'), title).toBe('imported');
    expect(numberAt(noteOf(title), 'attempts'), title).toBe(1);
    expect(textAt(noteOf(title), 'targetRef'), title).toMatch(/^(DOC|TASK)-\d+$/);
  }
  expect(JSON.stringify(afterAll)).not.toMatch(/rawContent|raw_content/);

  const renovationRef = textAt(noteOf('Renovation plan'), 'targetRef');
  await renovation.getByRole('link', { name: 'Renovation plan' }).click();
  await expect(page).toHaveURL(new RegExp(`/docs/${renovationRef}$`));
  await expect(page.getByRole('heading', { name: 'Renovation plan', level: 1 })).toBeVisible();
  const doc = await readDoc(api, renovationRef);
  expect(textAt(doc.body, 'title')).toBe('Renovation plan');
  expect(textAt(doc.body, 'contentMd').trim()).toBe('# Renovation\n\nPaint the living room.');
  await page.goto('/settings/tags');
  await expect(page.getByRole('textbox', { name: 'Name of tag home', exact: true })).toHaveValue('home');

  await page.goto('/imports/obsidian');
  await noteRow(page, 'Course notes').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText("The note wasn't imported", { exact: true })).toBeVisible(SLOW);
  await expect(page.getByText('The reason is still the same. The note stays only in the vault.')).toBeVisible();
  await expect(noteRow(page, 'Course notes')).toHaveAttribute('data-status', 'failed');
  await expect(noteRow(page, 'Course notes')).toContainText('The note is over the 1 MB limit per doc. The note stays only in the vault.');
  const last = await latestImport(api);
  const largeNote = listAt(last, 'notes').find((note) => textAt(note, 'title') === 'Course notes');
  expect(textAt(largeNote, 'errorCode')).toBe('doc_too_large');
  expect(numberAt(largeNote, 'attempts')).toBe(2);
  expect(isRecord(largeNote) && 'rawContent' in largeNote).toBe(false);
});

test('[e2e:import-stable-source] a second connection repeats the import without duplicating or writing; the archived item holds the source until it is restored', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const api = new Api(page.request);
  const space = await productSpace(api);
  const listId = await createListApi(api, space.id, uniqueName('List of the source'));
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const vault = uniqueName('Vault');
  const location = { kind: 'space', id: space.id };
  const first = await createAgentSession(api);
  const titles = { a: `Note A ${suffix}`, b: `Note B ${suffix}`, c: `Note C ${suffix}` };

  const refs = await withMcp(first.token, async (mcp) => {
    const begun = await mcp.call('begin_import', { vault, total: 3, idempotencyKey: newKey() });
    const importId = textAt(begun, 'importId');
    const a = await importDoc(mcp, vault, { importId, path: 'Notes/A.md', title: titles.a, kind: 'doc' }, { contentMd: 'Text of A.', location });
    const b = await importDoc(mcp, vault, { importId, path: 'Notes/B.md', title: titles.b, kind: 'doc' }, { contentMd: 'Text of B.', location });
    const c = await importTask(mcp, vault, { importId, path: 'Notes/C.md', title: titles.c, kind: 'task' }, { listId });
    await mcp.call('finish_import', { importId, idempotencyKey: newKey() });
    return { a: textAt(a, 'ref'), b: textAt(b, 'ref'), c: textAt(c, 'ref'), cId: textAt(c, 'id') };
  });

  const firstPeriod = await first.periodId();
  const second = await createAgentSession(api, 'Second');

  await withMcp(second.token, async (mcp) => {
    const begun = await mcp.call('begin_import', { vault, total: 3, idempotencyKey: newKey() });
    const importId = textAt(begun, 'importId');
    const again = async (path: string, title: string, kind: 'doc' | 'task', ref: string): Promise<void> => {
      const reply =
        kind === 'doc'
          ? await mcp.callRaw('create_doc', { title: `${title} (another title)`, location, contentMd: 'Another text.', source: sourceOf(vault, path), idempotencyKey: newKey() })
          : await mcp.callRaw('create_task', { listId, title: `${title} (another title)`, source: sourceOf(vault, path), idempotencyKey: newKey() });
      expect(reply.isError, reply.json).toBe(false);
      expect(textAt(reply.fields, 'ref')).toBe(ref);
      expect(reply.fields['replayed']).toBe(true);
      expect(reply.json).toContain(`"ref":"${ref}"`);
      expect(await mcp.toolDescription(kind === 'doc' ? 'create_doc' : 'create_task')).toContain('replayed true on a call with source means an item with this source already existed');
      await mcp.call('record_import_note', { importId, path, title, kind, status: 'imported', ref, idempotencyKey: newKey() });
    };
    await again('Notes/A.md', titles.a, 'doc', refs.a);
    await again('Notes/B.md', titles.b, 'doc', refs.b);
    await again('Notes/C.md', titles.c, 'task', refs.c);
    await mcp.call('finish_import', { importId, idempotencyKey: newKey() });
  });

  await page.goto('/imports/obsidian');
  const card = page.getByRole('region', { name: 'Import progress' });
  await expect(card).toContainText(second.sessionName, SLOW);
  await expect(card).toContainText(/Finished on /, SLOW);
  await expect(card).toContainText('3 imported');
  await expect(noteRow(page, titles.a).getByRole('link', { name: titles.a })).toHaveAttribute('href', new RegExp(`/docs/${refs.a}$`));
  await expect(noteRow(page, titles.b).getByRole('link', { name: titles.b })).toHaveAttribute('href', new RegExp(`/docs/${refs.b}$`));
  await expect(noteRow(page, titles.c).getByRole('link', { name: titles.c })).toHaveAttribute('href', new RegExp(`/tasks/${refs.c}$`));
  const titlesAfter = async (): Promise<string[]> => {
    const found = await api.get(await api.ws(`/search?q=${encodeURIComponent(suffix)}&limit=50`));
    return listAt(found.body, 'items').map((item) => textAt(item, 'title'));
  };
  await expect.poll(async () => (await titlesAfter()).sort()).toEqual([titles.a, titles.b, titles.c].sort());
  for (const ref of [refs.a, refs.b]) expect(textAt((await readDoc(api, ref)).body, 'contentMd')).toMatch(/^Text of [AB]\.$/);

  await page.goto(`/settings/connections/${first.connectionId}/periods/${firstPeriod}`);
  await expectPeriodPage(page, first.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const docsArchived = preview.getByRole('region', { name: 'Docs created in the period: will be archived' });
  await expect(docsArchived.getByText(refs.a, { exact: true })).toBeVisible();
  await expect(docsArchived.getByText(refs.b, { exact: true })).toBeVisible();
  const tasksArchived = preview.getByRole('region', { name: 'Created in the period: will be archived' });
  await expect(tasksArchived.getByText(refs.c, { exact: true })).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 3 items' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();
  const afterUndo = await latestImport(api);
  expect(listAt(afterUndo, 'notes').map((note) => textAt(note, 'status'))).toEqual(['imported', 'imported', 'imported']);

  await withMcp(first.token, async (mcp) => {
    const docAgain = await mcp.callRaw('create_doc', { title: titles.a, location, contentMd: 'Text of A.', source: sourceOf(vault, 'Notes/A.md'), idempotencyKey: newKey() });
    expect(docAgain.isError).toBe(true);
    expect(recordAt(docAgain.fields, 'error')).toMatchObject({ code: 'validation', details: { issues: [{ path: ['source'], code: 'source_archived' }] } });
    const taskAgain = await mcp.callRaw('create_task', { listId, title: titles.c, source: sourceOf(vault, 'Notes/C.md'), idempotencyKey: newKey() });
    expect(taskAgain.isError).toBe(true);
    expect(recordAt(taskAgain.fields, 'error')).toMatchObject({ code: 'validation', details: { issues: [{ path: ['source'], code: 'source_archived' }] } });
  });

  await page.goto('/archived');
  await expect(page.getByRole('heading', { name: 'Archived', level: 1 })).toBeVisible();
  await page.getByRole('textbox', { name: 'Search archived tasks' }).fill(refs.c);
  const taskRestored = page.waitForResponse((response) => response.request().method() === 'POST' && /\/tasks\/restore$/.test(response.url()));
  await page.getByRole('button', { name: `Restore ${refs.c}` }).click();
  expect((await taskRestored).status()).toBe(200);
  await expect(page.getByText(`${refs.c} restored`, { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="archived-row"]')).toHaveCount(0);

  await page.getByRole('tab', { name: /^Docs/ }).click();
  const docsSearch = page.getByRole('textbox', { name: 'Search archived docs' });
  await docsSearch.fill(refs.a);
  const docRestored = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/docs/${refs.a}/restore`));
  await page.getByRole('button', { name: `Restore ${refs.a}` }).click();
  expect((await docRestored).status()).toBe(200);
  await expect(page.getByText(`${refs.a} restored`, { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="archived-doc-row"]')).toHaveCount(0);
  await docsSearch.fill(refs.b);
  await expect(page.locator('[data-slot="archived-doc-row"]').filter({ hasText: refs.b })).toBeVisible();

  await withMcp(first.token, async (mcp) => {
    const docAgain = await mcp.callRaw('create_doc', { title: titles.a, location, contentMd: 'Text of A.', source: sourceOf(vault, 'Notes/A.md'), idempotencyKey: newKey() });
    expect(docAgain.isError, docAgain.json).toBe(false);
    expect(textAt(docAgain.fields, 'ref')).toBe(refs.a);
    expect(docAgain.fields['replayed']).toBe(true);
    const taskAgain = await mcp.callRaw('create_task', { listId, title: titles.c, source: sourceOf(vault, 'Notes/C.md'), idempotencyKey: newKey() });
    expect(taskAgain.isError, taskAgain.json).toBe(false);
    expect(textAt(taskAgain.fields, 'ref')).toBe(refs.c);
    expect(taskAgain.fields['replayed']).toBe(true);
    const stillArchived = await mcp.callRaw('create_doc', { title: titles.b, location, contentMd: 'Text of B.', source: sourceOf(vault, 'Notes/B.md'), idempotencyKey: newKey() });
    expect(stillArchived.isError).toBe(true);
    expect(recordAt(stillArchived.fields, 'error')).toMatchObject({ code: 'validation', details: { issues: [{ path: ['source'], code: 'source_archived' }] } });
  });
  const finalTitles = await titlesAfter();
  expect(finalTitles.filter((title) => title === titles.c)).toHaveLength(1);
  expect(finalTitles.filter((title) => title === titles.a).length).toBeLessThanOrEqual(1);
  expect(finalTitles.filter((title) => title === titles.b)).toHaveLength(0);
});
