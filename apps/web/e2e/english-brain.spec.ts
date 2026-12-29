import { expect, test } from '@playwright/test';

import { api, conversationIdOf, createArea, createTask, listAt, textAt, token, workspaceOf } from './ai-and-search-kit.ts';
import { signIn, statusRegion } from './helpers.ts';

test.use({ locale: 'en-US' });

test('[e2e:brain-in-english] in English, the Brain answers in English, labels the lookup "Read TASK-n", and the edit card and its Undo work', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'brain');
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Brain task ${token()}` });
  const statusOfTask = async (): Promise<string> => textAt(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${task.id}`), 'statusId');
  const before = await statusOfTask();

  await page.goto(`/lists/${area.listId}`);
  await expect(statusRegion(page, 'To do').getByText(task.title, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'AI chat', exact: true }).click();
  const chat = page.getByRole('complementary', { name: 'AI chat', exact: true });
  const field = chat.getByRole('textbox', { name: 'Message to Brain', exact: true });
  const answers = chat.getByRole('article', { name: "Brain's answer", exact: true });
  const ask = async (question: string, count: number) => {
    await field.fill(question);
    await field.press('Enter');
    await expect(answers).toHaveCount(count);
    await expect(answers.last()).toHaveAttribute('data-status', 'done');
  };

  await ask('What day is it today?', 1);
  await expect(answers.last().getByRole('group', { name: "Brain's lookups", exact: true }).getByRole('listitem')).toHaveText(['Checked the date and time']);
  await expect(answers.last()).toContainText(/Today is (Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), [A-Z][a-z]{2} \d{1,2}, \d{4}\./);

  await ask(`change ${task.ref} to In progress`, 2);
  const lookups = answers.last().getByRole('group', { name: "Brain's lookups", exact: true }).getByRole('listitem');
  await expect(lookups).toHaveText([`Read ${task.ref} · 1 result`, `Edited ${task.ref}`]);
  await expect(answers.last()).toContainText(`I changed ${task.ref}.`);

  const card = chat.getByRole('region', { name: `Edit of ${task.ref}`, exact: true });
  await expect(card.getByRole('listitem', { name: 'Status: To do → In progress', exact: true })).toBeVisible();
  await expect(card.getByText('Edited by Brain', { exact: true })).toBeVisible();
  await expect(statusRegion(page, 'In progress').getByText(task.title, { exact: true })).toBeVisible();
  expect(await statusOfTask()).not.toBe(before);

  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/edits\/[0-9a-f-]{36}\/undo$/.test(response.url()));
  await card.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await undone).status()).toBe(200);
  await expect(card.getByText('Undone', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  await expect(statusRegion(page, 'To do').getByText(task.title, { exact: true })).toBeVisible();
  expect(await statusOfTask()).toBe(before);

  const messages = listAt(await api(page, 'GET', `/workspaces/${ws.id}/chat/conversations/${conversationIdOf(page)}`), 'messages');
  expect(messages).toHaveLength(4);
});
