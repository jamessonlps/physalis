import { DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import { expect, test } from '@playwright/test';

import {
  Api,
  createDoc,
  docContent,
  docEditor,
  expectSaved,
  listAt,
  numberAt,
  occurrences,
  openDocEditor,
  readDoc,
  textAt,
  trackConsoleErrors,
  trackWebSockets,
  typeAtEnd,
  signIn,
} from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

test('[e2e:collaboration-two-tabs] two tabs of the same doc see what the other writes, the text stays in the API once each and a new tab shows everything', async ({ page, context }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Two of tabs'), contentMd: 'Initial text.' });
  const socketsA = trackWebSockets(page);
  const errorsA = trackConsoleErrors(page);

  const editorA = await openDocEditor(page, doc.ref, doc.title);
  const tabB = await context.newPage();
  const socketsB = trackWebSockets(tabB);
  const errorsB = trackConsoleErrors(tabB);
  const editorB = await openDocEditor(tabB, doc.ref, doc.title);
  await expect(editorA).toContainText('Initial text.');
  await expect(editorB).toContainText('Initial text.');
  for (const sockets of [socketsA, socketsB]) {
    expect(sockets.urls()).toHaveLength(1);
    expect(sockets.urls()[0]).toMatch(new RegExp(`/collab\\?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}$`));
  }
  for (const tab of [page, tabB]) {
    await expect(tab.getByText('This tab is out of date')).toHaveCount(0);
    await expect(tab.getByText("You don't have access to this doc")).toHaveCount(0);
  }

  await typeAtEnd(page, editorA, 'Written in A');
  await expect(editorB).toContainText('Written in A');
  await typeAtEnd(tabB, editorB, 'Written in B');
  await expect(editorA).toContainText('Written in B');
  await expect(editorB).toContainText('Written in A');

  await expectSaved(page);
  await expectSaved(tabB);
  await expect.poll(async () => occurrences(await docContent(api, doc.ref), 'Written in B')).toBe(1);
  const saved = await readDoc(api, doc.ref);
  const content = textAt(saved.body, 'contentMd');
  for (const text of ['Initial text.', 'Written in A', 'Written in B']) expect(occurrences(content, text), text).toBe(1);
  expect(numberAt(saved.body, 'revision')).toBeGreaterThan(1);
  expect(listAt(saved.body, 'agentEditors')).toEqual([]);
  const paragraphsA = await editorA.locator('p').allInnerTexts();

  await tabB.close();
  await page.close();
  const fresh = await context.newPage();
  const errorsFresh = trackConsoleErrors(fresh);
  await fresh.goto(`/docs/${doc.ref}`);
  const editorFresh = docEditor(fresh, doc.title);
  await expect(editorFresh).toContainText('Written in B');
  expect(await editorFresh.locator('p').allInnerTexts()).toEqual(paragraphsA);
  expect(paragraphsA.filter((text) => text !== '')).toHaveLength(3);
  expect([...errorsA(), ...errorsB(), ...errorsFresh()]).toEqual([]);
});

test('[e2e:tab-presence] your other tab shows up in the doc header while it is open, with no extra WebSocket or console error', async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Presence'), contentMd: 'Who is here.' });
  const socketsA = trackWebSockets(page);
  const errorsA = trackConsoleErrors(page);
  const sentence = 'You have this doc open in another tab';

  const editorA = await openDocEditor(page, doc.ref, doc.title);
  await expect(editorA).toContainText('Who is here.');
  await expectSaved(page);
  const peersA = page.locator('[data-slot="doc-peers"]');
  await expect(peersA).toHaveCount(0);

  const tabB = await context.newPage();
  const socketsB = trackWebSockets(tabB);
  const errorsB = trackConsoleErrors(tabB);
  const editorB = await openDocEditor(tabB, doc.ref, doc.title);
  await expect(editorB).toContainText('Who is here.');
  await expect(peersA).toContainText(sentence);
  await expect(tabB.locator('[data-slot="doc-peers"]')).toContainText(sentence);

  await tabB.close();
  await expect(peersA).toHaveCount(0);

  expect(socketsA.urls()).toHaveLength(1);
  expect(socketsA.open()).toHaveLength(1);
  expect(socketsB.urls()).toHaveLength(1);
  expect([...errorsA(), ...errorsB()]).toEqual([]);
});
