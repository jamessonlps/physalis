import { expect, test } from '@playwright/test';

import { answers, askInChat, lastAnswerDone, openChat } from './ai-and-search-kit.ts';
import {
  Api,
  boolAt,
  createAgentSession,
  createDoc,
  docContent,
  docEditor,
  expectSaved,
  newKey,
  openDocEditor,
  readDoc,
  signIn,
  textAt,
  withMcp,
} from './docs-and-agents-helpers.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';

test('[e2e:doc-edit-mcp] MCP edit_doc replaces and deletes passages anywhere in an open doc without leaving old text behind, preserving untouched sections', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const doc = await createDoc(api, {
    title: uniqueName('MCP edit doc'),
    contentMd: '## Section 1\n\nOld version of the rule.\n\nDisposable paragraph.\n\n## Section 2\n\nSection 2 intact.',
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Old version of the rule.');
  await expect(editor).toContainText('Disposable paragraph.');

  await withMcp(agent.token, async (mcp) => {
    const key = newKey();
    const args = {
      doc: doc.ref,
      edits: [
        { oldText: 'Old version of the rule.', newText: 'New version of the rule.' },
        { oldText: 'Disposable paragraph.', newText: '' },
      ],
      idempotencyKey: key,
    };
    const edited = await mcp.callRaw('edit_doc', args);
    expect(edited.isError, edited.json).toBe(false);
    expect(edited.fields['status']).toBe('queued');
    expect(boolAt(edited.fields, 'replayed')).toBe(false);
    expect(edited.json).toContain(`"operationId":"${textAt(edited.fields, 'operationId')}","status":"queued"`);

    const replayed = await mcp.call('edit_doc', args);
    expect(boolAt(replayed, 'replayed')).toBe(true);
    expect(textAt(replayed, 'operationId')).toBe(textAt(edited.fields, 'operationId'));

    await expect(editor).toContainText('New version of the rule.', { timeout: 15_000 });
    await expect(editor).not.toContainText('Old version of the rule.');
    await expect(editor).not.toContainText('Disposable paragraph.');
    await expect(editor).toContainText('Section 2 intact.');
    await expectSaved(page);

    await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain('New version of the rule.');
    const content = await docContent(api, doc.ref);
    expect(content).not.toContain('Old version of the rule.');
    expect(content).not.toContain('Disposable paragraph.');
    expect(content).toContain('Section 2 intact.');

    const resource = await mcp.readResource(`app://doc/${doc.ref}`);
    expect(resource.text).toContain('New version of the rule.');
    expect(resource.text).not.toContain('Old version of the rule.');
    expect(resource.text).not.toContain('Disposable paragraph.');

    const loaded = await readDoc(api, doc.ref);
    expect(textAt(loaded.body, 'contentMd')).toContain('New version of the rule.');
  });

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  const row = page.getByRole('listitem').filter({ hasText: 'Changed' }).filter({ hasText: doc.title });
  await expect(row).toContainText('text edited');
  await expect(row.getByRole('link', { name: new RegExp(`^${doc.ref}\\b`) })).toHaveAttribute('href', `/docs/${doc.ref}`);
  await expect(page.getByText(/ and 1 change$/)).toBeVisible();
});

test('[e2e:doc-edit-brain] Brain edit_doc replaces and deletes passages in an open doc via chat without leaving old text behind', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, {
    title: uniqueName('Brain edit doc'),
    contentMd: '## Section 1\n\nOld rule of the plan.\n\n## Section 2\n\nDisposable details.',
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Old rule of the plan.');

  await openChat(page);
  await askInChat(page, `Replace "Old rule of the plan." with "Rule revised by the Brain." in ${doc.ref}`);
  await lastAnswerDone(page);

  await expect(answers(page).last().locator('[data-slot="chat-doc-edit"]')).toContainText(`Edited ${doc.ref}`);
  await expect(editor).toContainText('Rule revised by the Brain.', { timeout: 15_000 });
  await expect(editor).not.toContainText('Old rule of the plan.');

  await askInChat(page, `Delete "Disposable details." from ${doc.ref}`);
  await lastAnswerDone(page);

  await expect(editor).not.toContainText('Disposable details.', { timeout: 15_000 });
  await expect(editor).toContainText('Rule revised by the Brain.');
  await expectSaved(page);

  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain('Rule revised by the Brain.');
  const content = await docContent(api, doc.ref);
  expect(content).not.toContain('Old rule of the plan.');
  expect(content).not.toContain('Disposable details.');
});

test('[e2e:doc-edit-screen] editing an existing passage directly on screen persists after reload and in the API without keeping the old text', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const api = new Api(page.request);
  const oldPhrase = 'Original sentence from the screen.';
  const doc = await createDoc(api, {
    title: uniqueName('Screen edit doc'),
    contentMd: `## Section 1\n\n${oldPhrase}\n\n## Section 2\n\nSecond section kept.`,
  });

  const editor = await openDocEditor(page, doc.ref, doc.title);
  const target = editor.getByText(oldPhrase, { exact: true });
  const box = await target.boundingBox();
  if (box === null) throw new Error('the target passage is not on screen');
  await target.click({ position: { x: box.width - 1, y: box.height / 2 } });
  for (let index = 0; index < oldPhrase.length; index += 1) await page.keyboard.press('Backspace');
  await page.keyboard.type('Sentence changed on screen.');

  await expect(editor).toContainText('Sentence changed on screen.');
  await expect(editor).not.toContainText(oldPhrase);
  await expectSaved(page);

  await page.reload();
  const reloaded = docEditor(page, doc.title);
  await expect(reloaded).toContainText('Sentence changed on screen.');
  await expect(reloaded).not.toContainText(oldPhrase);
  await expect(reloaded).toContainText('Second section kept.');

  await expect.poll(async () => docContent(api, doc.ref), { timeout: 15_000 }).toContain('Sentence changed on screen.');
  const content = await docContent(api, doc.ref);
  expect(content).not.toContain(oldPhrase);
  expect(content).toContain('Second section kept.');
});
