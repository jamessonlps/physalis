import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

import { uniqueName } from './helpers.ts';
import { api, at, connectMcp, createArea, signIn, textAt, workspaceOf } from './ai-and-search-kit.ts';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('[e2e:session-two-destinations] the connection created on the screen with two spaces lets the agent write in both, and one undo of the period archives both tasks', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const ws = await workspaceOf(page);
  const first = await createArea(page, ws.id, 'destination-a');
  const second = await createArea(page, ws.id, 'destination-b');
  const connectionName = uniqueName('Connection in two spaces');

  await page.goto('/settings/connections');
  await page.getByRole('button', { name: 'Create connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create connection' });
  await dialog.getByLabel('Connection name').fill(connectionName);
  await expect(dialog.getByRole('radio', { name: /^Read and write/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /^Chosen places/ }).click();
  for (const area of [first, second]) {
    await dialog.getByRole('button', { name: 'Add place' }).click();
    await page.getByRole('option', { name: new RegExp(escapeRegExp(area.spaceName)) }).click();
  }
  await expect(dialog.getByRole('list', { name: 'Places' }).getByRole('listitem')).toHaveCount(2);
  const created = page.waitForResponse((response) => response.request().method() === 'POST' && /\/connections$/.test(response.url()));
  await dialog.getByRole('button', { name: 'Create connection' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(at(response.request().postDataJSON(), 'places')).toEqual([
    { kind: 'space', id: first.spaceId },
    { kind: 'space', id: second.spaceId },
  ]);
  expect(at(response.request().postDataJSON(), 'expiresInDays')).toBe(90);
  const connectionId = textAt(await response.json(), 'connection', 'id');
  const token = (await page.getByLabel('Token', { exact: true }).textContent()) ?? '';
  expect(token).toMatch(/^psp_/);
  await page.getByRole('button', { name: "I've copied it" }).click();
  const agent = { token };

  const titles = [uniqueName('Task in the first space'), uniqueName('Task in the second space')];
  const mcp = await connectMcp(agent.token);
  const taskIds: string[] = [];
  try {
    const view = await mcp.call('get_session', {});
    expect(at(view, 'connection', 'places')).toEqual([
      { kind: 'space', id: first.spaceId, path: [first.spaceName] },
      { kind: 'space', id: second.spaceId, path: [second.spaceName] },
    ]);
    expect(at(view, 'connection', 'name')).toBe(connectionName);
    expect(at(view, 'period')).toBeNull();
    for (const [index, area] of [first, second].entries()) {
      const task = await mcp.call('create_task', { listId: area.listId, title: titles[index], idempotencyKey: randomUUID() });
      taskIds.push(textAt(task, 'id'));
    }
  } finally {
    await mcp.close();
  }

  await page.goto(`/settings/connections/${connectionId}`);
  const periods = page.getByRole('list', { name: 'Work periods' });
  await expect(periods.getByRole('listitem')).toHaveCount(1);
  await expect(periods.getByText('In progress', { exact: true })).toBeVisible();
  await periods.getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Work period', level: 1 })).toBeVisible();
  await expect(page.getByText('Period in progress')).toBeVisible();
  for (const title of titles) await expect(page.getByText(title, { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const toArchive = preview.getByRole('region', { name: 'Created in the period: will be archived' });
  await expect(toArchive).toBeVisible();
  for (const title of titles) await expect(toArchive.getByText(title, { exact: true })).toBeVisible();
  await preview.getByRole('button', { name: 'Undo 2 items' }).click();
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  for (const taskId of taskIds) {
    const task = await api(page, 'GET', `/workspaces/${ws.id}/tasks/${taskId}`);
    expect(at(task, 'archivedAt'), taskId).not.toBeNull();
  }
});
