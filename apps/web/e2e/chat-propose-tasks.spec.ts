import { expect, test, type Locator, type Page, type Response } from '@playwright/test';

import {
  answers,
  api,
  askInChat,
  chatPanel,
  conversationIdOf,
  createArea,
  escapeRegExp,
  lastAnswerDone,
  listAt,
  openChat,
  signIn,
  textAt,
  token,
  workspaceOf,
  type Area,
} from './ai-and-search-kit.ts';

async function titlesIn(page: Page, ws: string, listId: string): Promise<string[]> {
  const items = listAt(await api(page, 'GET', `/workspaces/${ws}/lists/${listId}/tasks?limit=50`), 'items');
  return items.map((item) => textAt(item, 'title'));
}

async function proposeTwo(page: Page, tag: string, openList = false): Promise<{ ws: string; area: Area; first: string; second: string; card: Locator; conversationId: string }> {
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'propose');
  const first = `Buy coffee ${tag}`;
  const second = `Call the bank ${tag}`;
  await page.goto(openList ? `/lists/${area.listId}` : '/');
  if (openList) await expect(page.getByRole('heading', { name: area.listName, level: 1 })).toBeVisible();
  await openChat(page);
  await askInChat(page, `create tasks: ${first}; ${second}`);
  await lastAnswerDone(page);
  const conversationId = conversationIdOf(page);
  const card = chatPanel(page).getByRole('region', { name: 'Proposed tasks' });
  await expect(card).toBeVisible();
  await expect(answers(page).last().getByText(/^Proposed tasks ·/)).toBeVisible();
  const tasks = card.getByRole('list', { name: 'Tasks in the proposal' }).getByRole('listitem');
  await expect(tasks).toHaveCount(2);
  await expect(tasks.nth(0)).toContainText(first);
  await expect(tasks.nth(1)).toContainText(second);
  await expect(card.getByText('Nothing is created until you accept.')).toBeVisible();
  return { ws: ws.id, area, first, second, card, conversationId };
}

async function chooseList(page: Page, card: Locator, name: string): Promise<void> {
  await card.getByRole('combobox', { name: /^List/ }).click();
  await page.getByPlaceholder('Search lists').fill(name);
  await page.getByRole('option', { name: new RegExp(`^${escapeRegExp(name)}`) }).click();
}

const isDecision = (response: Response, action: 'accept' | 'discard') => response.request().method() === 'POST' && new RegExp(`/proposals/[0-9a-f-]{36}/${action}$`).test(response.url());

test('[e2e:brain-propose-and-create] the Brain proposes two tasks in the open list (already chosen) and the person creates them: the refs appear, the list shows both and the reloaded conversation keeps the outcome', async ({ page }) => {
  const tag = token();
  const { ws, area, first, second, card, conversationId } = await proposeTwo(page, tag, true);
  const listView = page.getByRole('main');
  await expect(listView.getByText(first)).toBeHidden();

  expect(await titlesIn(page, ws, area.listId)).toEqual([]);
  await expect(card.getByRole('combobox', { name: /^List/ })).toContainText(area.listName);
  await expect(card.getByRole('button', { name: 'Create 2 tasks' })).toBeEnabled();

  const decided = page.waitForResponse((response) => isDecision(response, 'accept'));
  await card.getByRole('button', { name: 'Create 2 tasks' }).click();
  const response = await decided;
  expect(response.status()).toBe(200);
  expect(await response.request().headerValue('idempotency-key')).not.toBeNull();
  expect(response.request().postDataJSON()).toEqual({ listId: area.listId, taskIndexes: [0, 1] });
  const body: unknown = await response.json();
  const refs = [textAt(body, 'outcome', 'tasks', 0, 'ref'), textAt(body, 'outcome', 'tasks', 1, 'ref')];

  await expect(card.getByText(`Created 2 tasks in ${area.listName}`)).toBeVisible();
  await expect(card.getByRole('link', { name: `Open ${refs[0] ?? ''}: ${first}` })).toBeVisible();
  await expect(card.getByRole('link', { name: `Open ${refs[1] ?? ''}: ${second}` })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Create/ })).toBeHidden();
  expect((await titlesIn(page, ws, area.listId)).sort()).toEqual([first, second].sort());

  await expect(listView.getByText(first, { exact: true })).toBeVisible();
  await expect(listView.getByText(second, { exact: true })).toBeVisible();

  await page.goto(`/?chat=${conversationId}`);
  const reloaded = chatPanel(page).getByRole('region', { name: 'Proposed tasks' });
  await expect(reloaded.getByText(`Created 2 tasks in ${area.listName}`)).toBeVisible();
  await expect(reloaded.getByRole('link', { name: `Open ${refs[0] ?? ''}: ${first}` })).toBeVisible();
});

test('[e2e:brain-proposal-partial] unticking one of the tasks before accepting creates only the other', async ({ page }) => {
  const tag = token();
  const { ws, area, first, second, card } = await proposeTwo(page, tag);

  await card.getByRole('checkbox', { name: first }).uncheck();
  await expect(card.getByRole('button', { name: 'Create 1 task' })).toBeDisabled();
  await chooseList(page, card, area.listName);
  const decided = page.waitForResponse((response) => isDecision(response, 'accept'));
  await card.getByRole('button', { name: 'Create 1 task' }).click();
  const response = await decided;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ listId: area.listId, taskIndexes: [1] });

  await expect(card.getByText(`Created 1 task in ${area.listName}`)).toBeVisible();
  await expect(card.getByRole('link', { name: new RegExp(`^Open TASK-\\d+: ${escapeRegExp(second)}$`) })).toBeVisible();
  await expect(card.getByText(first)).toBeHidden();
  expect(await titlesIn(page, ws, area.listId)).toEqual([second]);
});

test('[e2e:brain-proposal-discarded] discarding shows "Proposal discarded", creates nothing and the reloaded conversation keeps the outcome', async ({ page }) => {
  const tag = token();
  const { ws, area, card, conversationId } = await proposeTwo(page, tag);

  const decided = page.waitForResponse((response) => isDecision(response, 'discard'));
  await card.getByRole('button', { name: 'Discard' }).click();
  expect((await decided).status()).toBe(200);
  await expect(card.getByText('Proposal discarded')).toBeVisible();
  await expect(card.getByRole('button', { name: /^Create/ })).toBeHidden();
  expect(await titlesIn(page, ws, area.listId)).toEqual([]);

  await page.goto(`/?chat=${conversationId}`);
  await expect(chatPanel(page).getByRole('region', { name: 'Proposed tasks' }).getByText('Proposal discarded')).toBeVisible();
  expect(await titlesIn(page, ws, area.listId)).toEqual([]);
});
