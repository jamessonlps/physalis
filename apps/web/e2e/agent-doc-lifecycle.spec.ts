import { expect, test } from '@playwright/test';

import { answers, askInChat, lastAnswerDone, openChat } from './ai-and-search-kit.ts';
import { Api, createAgentSession, createDoc, listAt, newKey, signIn, textAt, withMcp } from './docs-and-agents-helpers.ts';
import { expectPeriodPage, uniqueName } from './helpers.ts';

test('[e2e:agent-archives-doc] the MCP agent archives a doc and sends another to the "Trash", the person sees them out of the docs and the session undo brings both back', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const agent = await createAgentSession(api);
  const archived = await createDoc(api, { title: uniqueName('Doc the agent archives'), contentMd: "The person's text." });
  const trashed = await createDoc(api, { title: uniqueName('Doc the agent deletes'), contentMd: 'Another text.' });

  await withMcp(agent.token, async (mcp) => {
    const first = await mcp.call('archive_doc', { ref: archived.ref, idempotencyKey: newKey() });
    expect(first['state']).toBe('archived');
    const second = await mcp.call('delete_doc', { ref: trashed.ref, idempotencyKey: newKey() });
    expect(second['state']).toBe('trash');
  });

  await page.goto('/docs');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(main.getByRole('link', { name: archived.title, exact: true })).toHaveCount(0);
  await expect(main.getByRole('link', { name: trashed.title, exact: true })).toHaveCount(0);
  const trash = await api.get(await api.ws('/trash?limit=100'));
  expect(listAt(trash.body, 'items').some((item) => textAt(item, 'kind') === 'doc' && textAt(item, 'doc', 'ref') === trashed.ref)).toBe(true);
  expect((await api.get(await api.ws(`/docs/${archived.ref}`))).status).toBe(404);

  await page.goto(`/settings/connections/${agent.connectionId}/periods/${await agent.periodId()}`);
  await expectPeriodPage(page, agent.sessionName);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const back = preview.getByRole('region', { name: 'Docs the period archived, moved to Trash or restored: go back to how they were' });
  await expect(back.getByText(archived.ref, { exact: true })).toBeVisible();
  await expect(back.getByText(trashed.ref, { exact: true })).toBeVisible();
  await expect(back.getByText('Comes back from Archived.')).toBeVisible();
  await expect(back.getByText('Comes back from Trash.')).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 2 items' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  for (const [doc, text] of [[archived, "The person's text."], [trashed, 'Another text.']] as const) {
    const read = await api.get(await api.ws(`/docs/${doc.ref}`));
    expect(read.status).toBe(200);
    expect(textAt(read.body, 'contentMd')).toContain(text);
  }
  await page.goto('/docs');
  await expect(main.getByRole('link', { name: archived.title, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: trashed.title, exact: true })).toBeVisible();
});

test('[e2e:brain-archives-doc] the Brain archives a doc in the chat, the card says so, and the person undoes it through the card', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const doc = await createDoc(api, { title: uniqueName('Doc the Brain archives'), contentMd: "The person's text." });

  await openChat(page);
  await askInChat(page, `Archive ${doc.ref}`);
  const answer = await lastAnswerDone(page);
  await expect(answer.getByText(`Done in ${doc.ref}.`)).toBeVisible();
  const card = answers(page).last().getByRole('region', { name: `Archived: ${doc.ref}` });
  await expect(card.getByText('Done by Brain')).toBeVisible();
  await expect.poll(async () => (await api.get(await api.ws(`/docs/${doc.ref}`))).status).toBe(404);

  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/doc-actions\/[^/]+\/undo$/.test(response.url()));
  await card.getByRole('button', { name: 'Undo', exact: true }).click();
  const response = await undone;
  expect(response.status()).toBe(200);
  expect(response.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  await expect(card.getByText('Undone', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  const read = await api.get(await api.ws(`/docs/${doc.ref}`));
  expect(read.status).toBe(200);
  expect(textAt(read.body, 'contentMd')).toContain("The person's text.");
});
