import { readFile } from 'node:fs/promises';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { statusRegion, taskPanel } from './helpers.ts';
import {
  answers,
  api,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  createTask,
  escapeRegExp,
  lastAnswerDone,
  listAt,
  numberAt,
  openChat,
  signIn,
  textAt,
  token,
  workspaceOf,
} from './ai-and-search-kit.ts';

const isUndo = (response: { url: () => string; request: () => { method: () => string } }) => response.request().method() === 'POST' && /\/edits\/[0-9a-f-]{36}\/undo$/.test(response.url());

async function openListWithTask(page: Page, prefix: string, tag: string) {
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, prefix);
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Task of the Brain ${tag}` });
  await page.goto(`/lists/${area.listId}`);
  await expect(page.getByRole('heading', { name: area.listName, level: 1 })).toBeVisible();
  await expect(statusRegion(page, 'To do').getByText(task.title, { exact: true })).toBeVisible();
  await openChat(page);
  return { ws: ws.id, area, task };
}

async function askToStart(page: Page, ref: string): Promise<Locator> {
  await askInChat(page, `change ${ref} to In progress`);
  await lastAnswerDone(page);
  const card = chatPanel(page).getByRole('region', { name: `Edit of ${ref}` });
  await expect(card).toBeVisible();
  await expect(card.getByRole('listitem', { name: 'Status: To do → In progress' })).toBeVisible();
  return card;
}

test('[e2e:brain-edit-and-undo] asking "change TASK-n to In progress" changes the task and shows the card; "Undo" restores the status and shows "Undone"', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  const { ws, task } = await openListWithTask(page, 'editing', tag);
  const before = textAt(await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'statusId');

  const card = await askToStart(page, task.ref);
  await expect(answers(page).last().getByText(`Edited ${task.ref}`)).toBeVisible();
  await expect(card.getByText('Edited by Brain')).toBeVisible();
  await expect(card.getByText('Undone', { exact: true })).toBeHidden();

  await expect(statusRegion(page, 'In progress').getByText(task.title, { exact: true })).toBeVisible();
  await expect(statusRegion(page, 'To do').getByText(task.title, { exact: true })).toHaveCount(0);
  const after = textAt(await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'statusId');
  expect(after).not.toBe(before);
  const conversationId = conversationIdOf(page);
  const read = await api(page, 'GET', `/workspaces/${ws}/chat/conversations/${conversationId}`);
  expect(textAt(read, 'messages', 1, 'edits', 0, 'state')).toBe('applied');

  const undone = page.waitForResponse(isUndo);
  await card.getByRole('button', { name: 'Undo' }).click();
  const response = await undone;
  expect(response.status()).toBe(200);
  expect(await response.request().headerValue('idempotency-key')).not.toBeNull();
  expect(textAt(await response.json(), 'edit', 'state')).toBe('undone');

  await expect(card.getByText('Undone', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(statusRegion(page, 'To do').getByText(task.title, { exact: true })).toBeVisible();
  await expect(statusRegion(page, 'In progress').getByText(task.title, { exact: true })).toHaveCount(0);
  expect(textAt(await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'statusId')).toBe(before);

  await page.goto(`/?chat=${conversationId}`);
  await expect(chatPanel(page).getByRole('region', { name: `Edit of ${task.ref}` }).getByText('Undone', { exact: true })).toBeVisible();
});

test('[e2e:brain-edit-changed-after] changing the same field through the interface blocks "Undo" with the "changed after" sentence, changing nothing; changing another field does not block', async ({ page }) => {
  test.setTimeout(150_000);
  const tag = token();
  const { ws, area, task } = await openListWithTask(page, 'changed', tag);
  await askToStart(page, task.ref);
  const conversationId = conversationIdOf(page);

  await page.goto(`/lists/${area.listId}?task=${task.ref}&chat=${conversationId}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await panel.getByRole('button', { name: 'In progress' }).click();
  await page.getByRole('menuitem', { name: /^Done/ }).click();
  await expect(panel.getByRole('button', { name: /^Done/ })).toBeVisible();
  const changed = textAt(await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'statusId');
  const revision = numberAt(await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`), 'revision');

  await page.goto(`/lists/${area.listId}?chat=${conversationId}`);
  const blocked = chatPanel(page).getByRole('region', { name: `Edit of ${task.ref}` });
  await expect(blocked).toBeVisible();
  const undone = page.waitForResponse(isUndo);
  await blocked.getByRole('button', { name: 'Undo' }).click();
  expect((await undone).status()).toBe(422);
  await expect(blocked.getByRole('alert')).toHaveText("The task changed after this edit. Nothing was undone, so that change isn't lost.");
  await expect(blocked.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(blocked.getByText('Undone', { exact: true })).toBeHidden();
  const current = await api(page, 'GET', `/workspaces/${ws}/tasks/${task.id}`);
  expect(textAt(current, 'statusId')).toBe(changed);
  expect(numberAt(current, 'revision')).toBe(revision);

  const other = await createTask(page, ws, { listId: area.listId, title: `Another task of the Brain ${tag}` });
  await page.goto(`/lists/${area.listId}?chat=${conversationId}`);
  await askInChat(page, `change ${other.ref} to In progress`);
  await expect(answers(page)).toHaveCount(2);
  await lastAnswerDone(page);
  const otherCard = chatPanel(page).getByRole('region', { name: `Edit of ${other.ref}` });
  await expect(otherCard.getByRole('listitem', { name: 'Status: To do → In progress' })).toBeVisible();
  const edited = await api(page, 'GET', `/workspaces/${ws}/tasks/${other.id}`);
  await api(page, 'PATCH', `/workspaces/${ws}/tasks/${other.id}`, { taskId: other.id, expectedRevision: numberAt(edited, 'revision'), changes: { priority: 'high' } });
  const startedStatus = textAt(edited, 'statusId');

  const otherUndone = page.waitForResponse(isUndo);
  await otherCard.getByRole('button', { name: 'Undo' }).click();
  expect((await otherUndone).status()).toBe(200);
  await expect(otherCard.getByText('Undone', { exact: true })).toBeVisible();
  const restored = await api(page, 'GET', `/workspaces/${ws}/tasks/${other.id}`);
  expect(textAt(restored, 'statusId')).not.toBe(startedStatus);
  expect(textAt(restored, 'priority')).toBe('high');
});

test('[e2e:brain-export-conversation] "Export as Markdown" downloads a .md with the question and the answer', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  await page.goto('/');
  await openChat(page);
  const question = `Summarize the project ${tag}`;
  await askInChat(page, question);
  await lastAnswerDone(page);
  const conversationId = conversationIdOf(page);
  const read = await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`);
  const answerMarkdown = textAt(read, 'messages', 1, 'markdown');

  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  await chatPanel(page).getByRole('button', { name: `More actions: ${question}` }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export as Markdown' }).click();
  const download = await downloading;

  expect(download.suggestedFilename()).toMatch(new RegExp(`^${escapeRegExp(question)}-\\d{4}-\\d{2}-\\d{2}\\.md$`));
  const path = await download.path();
  const text = await readFile(path, 'utf8');
  expect(text).toContain(`# ${question}`);
  expect(text).toContain(question);
  expect(text).toContain(answerMarkdown.trim());
  expect(text).not.toContain('<source');
  expect(text).not.toContain('<source');
});

test('[e2e:brain-conversation-usage] after an answer, the popover shows the fake provider with tokens and the total', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  await page.goto('/');
  await openChat(page);
  await askInChat(page, `Summarize the project ${tag}`);
  await lastAnswerDone(page);
  const conversationId = conversationIdOf(page);

  const read = page.waitForResponse((response) => response.request().method() === 'GET' && response.url().endsWith(`/chat/conversations/${conversationId}/usage`));
  await chatPanel(page).getByRole('button', { name: /^Usage in this conversation/ }).click();
  expect((await read).status()).toBe(200);
  const usage = await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}/usage`);
  const rows = listAt(usage, 'byModel');
  expect(rows).toHaveLength(1);

  const popover = page.getByRole('dialog', { name: 'Usage in this conversation' });
  await expect(popover).toBeVisible();
  const table = popover.getByRole('table');
  const row = table.getByRole('row').filter({ hasText: 'Test provider' });
  await expect(row).toBeVisible();
  const grouped = (value: number): string => value.toLocaleString('en');
  const input = numberAt(rows[0], 'inputTokens');
  const output = numberAt(rows[0], 'outputTokens');
  expect(input).toBeGreaterThan(0);
  expect(output).toBeGreaterThan(0);
  await expect(row.getByRole('cell').nth(0)).toHaveText(grouped(numberAt(rows[0], 'calls')));
  await expect(row.getByRole('cell').nth(1)).toHaveText(grouped(input));
  await expect(row.getByRole('cell').nth(2)).toHaveText(grouped(output));
  const total = table.getByRole('row').filter({ hasText: /^Total/ });
  await expect(total.getByRole('cell').nth(0)).toHaveText(grouped(numberAt(usage, 'total', 'calls')));
  await expect(total.getByRole('cell').nth(1)).toHaveText(grouped(numberAt(usage, 'total', 'inputTokens')));
  await expect(total.getByRole('cell').nth(2)).toHaveText(grouped(numberAt(usage, 'total', 'outputTokens')));
});
