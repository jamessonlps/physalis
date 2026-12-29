import { expect, test } from '@playwright/test';

import {
  Api,
  boolAt,
  createAgentSession,
  periodTotals,
  createDoc,
  docContent,
  expectSaved,
  listAt,
  newKey,
  occurrences,
  openDocEditor,
  productSpace,
  readDoc,
  textAt,
  typeAtEnd,
  withMcp,
  signIn,
} from './docs-and-agents-helpers.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';

test('[e2e:collaboration-agent-writes] the agent creates a doc and appends text through MCP (idempotent, queued) while the person types: nothing is lost, the app://doc resource and the work period screen show the writes and the right totals', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const space = await productSpace(api);
  const agent = await createAgentSession(api);
  const doc = await createDoc(api, { title: uniqueName("The person's doc"), contentMd: 'Initial text.' });
  const agentTitle = uniqueName("The agent's doc");

  const editor = await openDocEditor(page, doc.ref, doc.title);
  await expect(editor).toContainText('Initial text.');

  await withMcp(agent.token, async (mcp) => {
    const createKey = newKey();
    const createArgs = { title: agentTitle, location: { kind: 'space', id: space.id }, contentMd: 'Created by the agent.', idempotencyKey: createKey };
    const created = await mcp.call('create_doc', createArgs);
    expect(textAt(created, 'ref')).toMatch(/^DOC-\d+$/);
    expect(created['revision']).toBe(1);
    expect(boolAt(created, 'replayed')).toBe(false);
    expect(textAt(created, 'trace_id')).toMatch(/^[0-9a-f]{32}$/);
    const again = await mcp.call('create_doc', createArgs);
    expect(textAt(again, 'id')).toBe(textAt(created, 'id'));
    expect(boolAt(again, 'replayed')).toBe(true);
    const agentDocRef = textAt(created, 'ref');
    const agentDoc = await readDoc(api, agentDocRef);
    expect(textAt(agentDoc.body, 'contentMd')).toBe('Created by the agent.');
    expect(textAt(agentDoc.body, 'createdByActorId')).toBe(agent.agentId);

    await typeAtEnd(page, editor, 'Written by the person');
    const appendKey = newKey();
    const appendArgs = { doc: doc.ref, contentMd: 'Attached by the agent.', idempotencyKey: appendKey };
    const appended = await mcp.callRaw('append_to_doc', appendArgs);
    expect(appended.isError, appended.json).toBe(false);
    expect(appended.fields['status']).toBe('queued');
    expect(boolAt(appended.fields, 'replayed')).toBe(false);
    expect(textAt(appended.fields, 'operationId')).not.toBe('');
    expect(appended.json).toContain('"status":"queued"');
    const appendedAgain = await mcp.call('append_to_doc', appendArgs);
    expect(boolAt(appendedAgain, 'replayed')).toBe(true);
    expect(textAt(appendedAgain, 'operationId')).toBe(textAt(appended.fields, 'operationId'));

    await expect(editor).toContainText('Attached by the agent.');
    await expect(editor).toContainText('Initial text.');
    await expect(editor).toContainText('Written by the person');
    await expectSaved(page);
    await expect.poll(async () => occurrences(await docContent(api, doc.ref), 'Attached by the agent.')).toBe(1);
    const merged = await readDoc(api, doc.ref);
    const content = textAt(merged.body, 'contentMd');
    for (const text of ['Initial text.', 'Written by the person', 'Attached by the agent.']) expect(occurrences(content, text), text).toBe(1);
    expect(listAt(merged.body, 'agentEditors').map((entry) => textAt(entry, 'actorId'))).toEqual([agent.agentId]);
    await expect(page.locator('[data-slot="agent-editing-notice"]')).toContainText(`${agent.agentName} is writing in this doc`);
    await expect(editor).toBeEditable();

    const resource = await mcp.readResource(`app://doc/${doc.ref}`);
    expect(resource.mimeType).toBe('text/markdown');
    expect(resource.text).toContain(doc.ref);
    expect(resource.text).toContain(doc.title);
    for (const text of ['Initial text.', 'Written by the person', 'Attached by the agent.']) expect(resource.text, text).toContain(text);
    const stillAgentDoc = await readDoc(api, agentDocRef);
    expect(textAt(stillAgentDoc.body, 'contentMd')).toBe('Created by the agent.');

    await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
    await expectPeriodPage(page, agent.sessionName);
    const createdRow = page.getByRole('listitem').filter({ hasText: 'Created the doc' }).filter({ hasText: agentTitle });
    await expect(createdRow.getByRole('link', { name: new RegExp(`^${agentDocRef}\\b`) })).toHaveAttribute('href', `/docs/${agentDocRef}`);
    const updatedRow = page.getByRole('listitem').filter({ hasText: 'Changed' }).filter({ hasText: doc.title });
    await expect(updatedRow.getByRole('link', { name: new RegExp(`^${doc.ref}\\b`) })).toHaveAttribute('href', `/docs/${doc.ref}`);
    expect(await periodTotals(api, await agent.periodId())).toMatchObject({ create_doc: 1, append_to_doc: 1 });
  });
});
