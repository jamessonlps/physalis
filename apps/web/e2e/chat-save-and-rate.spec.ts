import { expect, test, type Page } from '@playwright/test';

import { taskPanel } from './helpers.ts';
import {
  api,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  createListIn,
  createTask,
  escapeRegExp,
  lastAnswerDone,
  listAt,
  openChat,
  signIn,
  textAt,
  token,
  workspaceOf,
  at,
} from './ai-and-search-kit.ts';

async function chooseDestination(page: Page, label: RegExp | string, name: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: label }).click();
  await page.getByPlaceholder('Search spaces, folders, or lists').fill(name);
  await page.getByRole('option', { name: new RegExp(`^${escapeRegExp(name)}`) }).click();
}

test('[e2e:chat-save-as-doc] saving the answer as a doc in a chosen list creates the doc with the "Sources" section, and "Open" leads to it', async ({ page }) => {
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'save-doc');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Source task ${tag}` });

  await page.goto('/');
  await openChat(page);
  await askInChat(page, `${tag} Summarize ${task.ref}`);
  const answer = await lastAnswerDone(page);
  await answer.getByRole('button', { name: 'Save as doc' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save as doc' });
  await expect(dialog.getByRole('button', { name: 'Save as doc' })).toBeDisabled();
  await expect(dialog.getByLabel('Title')).toHaveValue(/^I received your request/);
  await expect(dialog.getByLabel('Title')).not.toHaveValue('New conversation');

  await chooseDestination(page, 'Where to save', area.listName);
  const title = `Doc do chat ${tag}`;
  await dialog.getByLabel('Title').fill(title);
  const created = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(`/workspaces/${ws.id}/docs`));
  await dialog.getByRole('button', { name: 'Save as doc' }).click();
  const sent: unknown = (await created).postDataJSON();
  expect(textAt(sent, 'title')).toBe(title);
  expect(at(sent, 'location')).toEqual({ kind: 'list', id: area.listId });
  expect(textAt(sent, 'contentMd')).toContain('## Sources');
  await expect(dialog).toBeHidden();

  const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Doc created' });
  await expect(toast.getByText(new RegExp(`^DOC-\\d+ ${escapeRegExp(title)}$`))).toBeVisible();
  await toast.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/docs\/DOC-\d+/);
  const ref = /\/docs\/(DOC-\d+)/.exec(page.url())?.[1];
  if (ref === undefined) throw new Error('the doc route does not carry the ref');
  await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();

  const doc = await api(page, 'GET', `/workspaces/${ws.id}/docs/${ref}`);
  expect(textAt(doc, 'contentMd')).toContain('This is a test reply from the fake provider.');
  expect(textAt(doc, 'contentMd')).toMatch(new RegExp(`## Sources\\n\\n- \\[1\\] ${task.ref} · ${escapeRegExp(task.title)} \\(revision \\d+\\)`));
  expect(at(doc, 'location')).toEqual({ kind: 'list', id: area.listId });
  await expect(page.getByText(`${task.ref} · ${task.title}`, { exact: false }).first()).toBeVisible();
});

test('[e2e:chat-save-as-task] saving the answer as a task in the chosen list creates the task with a description equal to the answer, and "Open" shows the task', async ({ page }) => {
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'save-task');
  const otherName = `Another list ${tag}`;
  const otherId = await createListIn(page, ws.id, area.spaceId, otherName);
  const source = await createTask(page, ws.id, { listId: area.listId, title: `Source task ${tag}` });

  await page.goto(`/lists/${area.listId}`);
  await expect(page.getByRole('heading', { name: area.listName, level: 1 })).toBeVisible();
  await openChat(page);
  await askInChat(page, `${tag} Summarize ${source.ref}`);
  const answer = await lastAnswerDone(page);
  await answer.getByRole('button', { name: 'Save as task' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save as task' });
  await expect(dialog.getByRole('combobox', { name: new RegExp(`^List: .*${escapeRegExp(area.listName)}$`) })).toBeVisible();
  await dialog.getByRole('combobox', { name: /^List: / }).click();
  await expect(page.getByRole('option', { name: new RegExp(`^${escapeRegExp(area.spaceName)}`) })).toBeDisabled();
  await page.keyboard.press('Escape');

  await chooseDestination(page, /^List: /, otherName);
  const title = `Chat task ${tag}`;
  await dialog.getByLabel('Title').fill(title);
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/workspaces/${ws.id}/tasks`));
  await dialog.getByRole('button', { name: 'Save as task' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const body: unknown = await response.json();
  const ref = textAt(body, 'ref');
  expect(textAt(body, 'listId')).toBe(otherId);
  await expect(dialog).toBeHidden();

  const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Task created' });
  await expect(toast.getByText(`${ref} ${title}`)).toBeVisible();
  await toast.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(new RegExp(`task=${ref}`));
  await expect(taskPanel(page).getByRole('heading', { name: title, level: 2 })).toBeVisible();
  await expect(taskPanel(page).getByText(/^I received your request/)).toBeVisible();
  await expect(taskPanel(page).getByText(`${source.ref} · ${source.title}`, { exact: false })).toBeVisible();
  const saved = await api(page, 'GET', `/workspaces/${ws.id}/tasks/${ref}`);
  expect(textAt(saved, 'descriptionMd')).toContain('## Sources');
  expect(textAt(saved, 'listId')).toBe(otherId);
});

test('[e2e:chat-rate] the positive rating, its withdrawal and the negative one with reason and note stay in the conversation read through the API', async ({ page }) => {
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  await page.goto('/');
  await openChat(page);
  await askInChat(page, `${tag} question to rate`);
  const answer = await lastAnswerDone(page);
  const conversationId = conversationIdOf(page);

  const feedback = async (): Promise<unknown> => {
    const messages = listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationId}`), 'messages');
    return at(messages.at(-1), 'feedback');
  };

  await answer.getByRole('button', { name: 'Good response' }).click();
  await expect.poll(feedback).toEqual({ rating: 'up', reason: null, note: null });
  await expect(answer.getByRole('button', { name: 'Remove good rating' })).toHaveAttribute('aria-pressed', 'true');

  await answer.getByRole('button', { name: 'Remove good rating' }).click();
  await expect.poll(feedback).toBeNull();
  await expect(answer.getByRole('button', { name: 'Good response' })).toHaveAttribute('aria-pressed', 'false');

  await answer.getByRole('button', { name: 'Bad response' }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: 'Context was missing' }).click();
  await form.getByLabel('Tell us more, if you like').fill(`the list was missing ${tag}`);
  await form.getByRole('button', { name: 'Submit feedback' }).click();
  await expect.poll(feedback).toEqual({ rating: 'down', reason: 'missing_context', note: `the list was missing ${tag}` });
  const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Feedback sent' });
  await expect(toast.getByText('The answer goes to the golden set review queue.')).toBeVisible();
  await expect(toast.getByRole('button', { name: 'View queue' })).toBeVisible();
  await expect(chatPanel(page).getByText('Sent for review')).toBeVisible();
});
