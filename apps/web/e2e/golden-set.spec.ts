import { expect, test, type Page } from '@playwright/test';

import {
  answers,
  api,
  askInChat,
  at,
  chatPanel,
  lastAnswerDone,
  listAt,
  numberAt,
  openChat,
  send,
  signIn,
  textAt,
  token,
  workspaceOf,
} from './ai-and-search-kit.ts';

async function queue(page: Page, ws: string, state: 'pending' | 'accepted' | 'rejected'): Promise<unknown> {
  return api(page, 'GET', `/workspaces/${ws}/golden-review?state=${state}&limit=50`);
}

function card(page: Page, tag: string) {
  return page.getByRole('article', { name: new RegExp(`^Rating of .*${tag}`) });
}

async function rateDown(page: Page, reason: string, note?: string): Promise<void> {
  const answer = answers(page).last();
  await answer.getByRole('button', { name: 'Bad response' }).click();
  const form = page.getByRole('dialog');
  await form.getByRole('radio', { name: reason }).click();
  if (note !== undefined) await form.getByLabel('Tell us more, if you like').fill(note);
  await form.getByRole('button', { name: 'Submit feedback' }).click();
}

test('[e2e:review-queue] a negative rating in the chat goes into the queue, accepting with the cause corrected moves it to "Accepted", rejecting another moves it to "Rejected", and a repeated decision and withdrawing the decided rating are refused', async ({ page }) => {
  test.setTimeout(120_000);
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const before = numberAt(await queue(page, ws.id, 'pending'), 'pendingCount');

  await page.goto('/');
  await openChat(page);
  const firstQuestion = `${tag}a Which tasks are due this week?`;
  await askInChat(page, firstQuestion);
  await lastAnswerDone(page);
  await rateDown(page, 'Cited the wrong item', 'cited the wrong one');

  const toast = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Feedback sent' });
  await expect(toast.getByText('The answer goes to the golden set review queue.')).toBeVisible();
  await toast.getByRole('button', { name: 'View queue' }).click();
  await expect(page).toHaveURL(/\/settings\/golden-set/);
  const navigation = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(navigation.getByRole('link', { name: 'Golden set' })).toHaveAttribute('aria-current', 'page');
  const names = (await navigation.getByRole('link').allInnerTexts()).map((name) => name.trim());
  const position = (prefix: string): number => names.findIndex((name) => name === prefix || name.startsWith(`${prefix} `));
  expect(position('Golden set')).toBe(position('AI') + 1);
  expect(position('Connections')).toBe(position('Golden set') + 1);
  await expect(page.getByText(before + 1 === 1 ? '1 answer to review' : `${String(before + 1)} answers to review`)).toBeVisible();

  const first = card(page, `${tag}a`);
  await expect(first.getByRole('region', { name: 'Your question' }).getByText(firstQuestion, { exact: true })).toBeVisible();
  await expect(first.getByRole('region', { name: "Brain's answer" })).toBeVisible();
  await expect(first.getByText('Cited the wrong item', { exact: true })).toBeVisible();
  await expect(first.getByText('cited the wrong one', { exact: true })).toBeVisible();
  await first.getByRole('combobox', { name: 'Cause' }).click();
  await expect(page.getByRole('option', { name: 'Ranking (cited the wrong item), suggested' })).toBeVisible();
  await page.getByRole('option', { name: 'Context (context was missing)' }).click();
  await first.getByLabel('Note (optional)').fill('the list context was missing');
  const accepted = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes('/golden-review/') && response.url().endsWith('/decision'));
  await first.getByRole('button', { name: 'Accept' }).click();
  expect((await accepted).status()).toBe(200);
  await expect(first).toHaveCount(0);
  await expect(page.getByText(before === 0 ? 'Nothing to review' : before === 1 ? '1 answer to review' : `${String(before)} answers to review`).first()).toBeVisible();

  await page.getByRole('navigation', { name: 'Queue states' }).getByRole('link', { name: /^Accepted/ }).click();
  await expect(page).toHaveURL(/decision=accepted/);
  await expect(first.getByText('Accepted', { exact: true })).toBeVisible();
  await expect(first.getByText('Context (suggested: Ranking)', { exact: true })).toBeVisible();
  await expect(first.getByText('the list context was missing', { exact: true })).toBeVisible();
  await expect(first.getByText(/^Accepted by you on [A-Z][a-z]{2} \d{1,2}, \d{4} at \d{1,2}:\d{2}\s[AP]M$/)).toBeVisible();

  await chatPanel(page).getByRole('button', { name: 'New conversation' }).click();
  await expect(page).toHaveURL(/chat=new/);
  const secondQuestion = `${tag}b Which tasks are due this week?`;
  const firstSend = page.waitForRequest((request) => request.method() === 'POST' && new URL(request.url()).pathname === `/api/workspaces/${ws.id}/chat/messages`);
  await askInChat(page, secondQuestion);
  await firstSend;
  await lastAnswerDone(page);
  await rateDown(page, "Didn't find something that exists");
  await page.getByRole('navigation', { name: 'Queue states' }).getByRole('link', { name: /^Pending/ }).click();
  const second = card(page, `${tag}b`);
  await expect(second.getByText("Didn't find something that exists", { exact: true })).toBeVisible();
  await second.getByRole('button', { name: 'Reject' }).click();
  await expect(second).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Queue states' }).getByRole('link', { name: /^Rejected/ }).click();
  await expect(second.getByText('Rejected', { exact: true })).toBeVisible();
  await expect(second.getByText('Search', { exact: true })).toBeVisible();
  await expect(second.getByText(/^Rejected by you on /)).toBeVisible();

  const acceptedQueue = await queue(page, ws.id, 'accepted');
  const candidate = listAt(acceptedQueue, 'items').find((item) => textAt(item, 'conversation', 'title').includes(`${tag}a`));
  if (candidate === undefined) throw new Error('the accepted candidate is not in the queue');
  const repeated = await send(page, 'POST', `/workspaces/${ws.id}/golden-review/${textAt(candidate, 'id')}/decision`, { decision: 'reject' });
  expect(repeated.status).toBe(422);
  expect(at(repeated.body, 'error', 'details', 'issues')).toEqual([{ path: ['candidateId'], code: 'candidate_decided' }]);
  const after = listAt(await queue(page, ws.id, 'accepted'), 'items').find((item) => textAt(item, 'id') === textAt(candidate, 'id'));
  expect(textAt(after, 'state')).toBe('accepted');
  expect(textAt(after, 'cause')).toBe('context');
  expect(textAt(after, 'suggestedCause')).toBe('ranking');
  expect(textAt(after, 'decidedByActorId')).toBe(ws.actorId);
  expect(textAt(after, 'note')).toBe('the list context was missing');

  await chatPanel(page).getByRole('button', { name: 'Conversation history' }).click();
  await chatPanel(page).getByRole('button', { name: new RegExp(`^${tag}a`) }).click();
  const rated = answers(page).last();
  await expect(rated.getByRole('button', { name: 'Remove bad rating' })).toHaveAttribute('aria-pressed', 'true');
  await rated.getByRole('button', { name: 'Remove bad rating' }).click();
  const error = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'This rating was already reviewed' });
  await expect(error.getByText("It can't be withdrawn anymore.")).toBeVisible();
  await expect(rated.getByRole('button', { name: 'Remove bad rating' })).toHaveAttribute('aria-pressed', 'true');
});
