import { expect, test } from '@playwright/test';

import { askInChat, lastAnswerDone, openChat } from './ai-and-search-kit.ts';
import {
  Api,
  createAgentSession,
  createDoc,
  docContent,
  docEditorUnderPanel,
  expectRestoreAccepted,
  expectSaved,
  newKey,
  openDocEditor,
  openVersionHistory,
  signIn,
  versionEntry,
  withMcp,
} from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

test('[e2e:doc-version-restore-after-mcp] a paragraph the agent deleted with edit_doc comes back by restoring the previous version', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const doc = await createDoc(api, {
    title: uniqueName('MCP versions doc'),
    contentMd: 'First paragraph stays.\n\nParagraph the agent deletes.\n\nLast paragraph stays.',
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Paragraph the agent deletes.');
  await withMcp(agent.token, async (mcp) => {
    await mcp.call('edit_doc', { doc: doc.ref, edits: [{ oldText: 'Paragraph the agent deletes.', newText: '' }], idempotencyKey: newKey() });
  });
  await expect(editor).not.toContainText('Paragraph the agent deletes.', { timeout: 15_000 });
  await expectSaved(page);

  const panel = await openVersionHistory(page, doc.ref);
  await expect(panel.getByText(/via MCP/).first()).toBeVisible();
  const before = versionEntry(panel, /First saved version/);
  await expect(before).toBeVisible();
  await expect(docEditorUnderPanel(page, doc.title)).toContainText('First paragraph stays.');

  await before.click();
  await expect(panel.getByRole('region', { name: 'Text of this version' })).toContainText('Paragraph the agent deletes.');
  await panel.getByRole('button', { name: 'Restore this version' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Restore this version?' });
  const restored = await expectRestoreAccepted(page, () => confirm.getByRole('button', { name: 'Restore', exact: true }).click());
  expect(restored).toContain('/restore');

  await expect(panel.getByText(/Restored the version from/).first()).toBeVisible({ timeout: 20_000 });
  await expect(docEditorUnderPanel(page, doc.title)).toContainText('Paragraph the agent deletes.', { timeout: 15_000 });
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain('Paragraph the agent deletes.');
});

test('[e2e:doc-version-restore-hunk] restoring one passage brings it back and keeps the other passage the agent changed', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const doc = await createDoc(api, {
    title: uniqueName('Passage versions doc'),
    contentMd: 'Alpha as it was.\n\nParagraph fixed in the middle.\n\nBeta as it was.',
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await withMcp(agent.token, async (mcp) => {
    await mcp.call('edit_doc', {
      doc: doc.ref,
      edits: [
        { oldText: 'Alpha as it was.', newText: 'Alpha from the agent.' },
        { oldText: 'Beta as it was.', newText: 'Beta from the agent.' },
      ],
      idempotencyKey: newKey(),
    });
  });
  await expect(editor).toContainText('Beta from the agent.', { timeout: 15_000 });
  await expect(editor).toContainText('Alpha from the agent.');
  await expectSaved(page);

  const panel = await openVersionHistory(page, doc.ref);
  await versionEntry(panel, /First saved version/).click();
  await panel.getByRole('tab', { name: 'Compare with current' }).click();
  const passages = panel.getByRole('button', { name: 'Restore this passage' });
  await expect(passages).toHaveCount(2);
  await expect(panel.locator('[data-slot="doc-version-hunk"]').first()).toContainText('Alpha as it was.');
  expect(await expectRestoreAccepted(page, () => passages.first().click())).toContain('/restore');

  const behind = docEditorUnderPanel(page, doc.title);
  await expect(behind).toContainText('Alpha as it was.', { timeout: 15_000 });
  await expect(behind).toContainText('Beta from the agent.');
  await expect(behind).not.toContainText('Alpha from the agent.');
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain('Alpha as it was.');
  const content = await docContent(api, doc.ref);
  expect(content).toContain('Beta from the agent.');
  expect(content).not.toContain('Beta as it was.');
});

test('[e2e:doc-version-restore-after-brain] a paragraph the Brain deleted comes back by restoring the previous version', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const api = new Api(page.request);
  const paragraph = 'Paragraph that the Brain deletes.';
  const doc = await createDoc(api, {
    title: uniqueName('Brain versions doc'),
    contentMd: `## Section 1\n\nText that stays.\n\n${paragraph}`,
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await openChat(page);
  await askInChat(page, `Delete "${paragraph}" in ${doc.ref}`);
  await lastAnswerDone(page);
  await expect(editor).not.toContainText(paragraph, { timeout: 15_000 });
  await expectSaved(page);

  const panel = await openVersionHistory(page, doc.ref);
  await expect(versionEntry(panel, /Brain,/).first()).toBeVisible();
  await versionEntry(panel, /First saved version/).click();
  await panel.getByRole('button', { name: 'Restore this version' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Restore this version?' });
  await expectRestoreAccepted(page, () => confirm.getByRole('button', { name: 'Restore', exact: true }).click());

  await expect(docEditorUnderPanel(page, doc.title)).toContainText(paragraph, { timeout: 15_000 });
  await expectSaved(page);
  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain(paragraph);
});
