import { randomUUID } from 'node:crypto';
import { ChangeEvent } from '@physalis/contracts';
import { expect, test, type Page } from '@playwright/test';

import { uniqueName } from './helpers.ts';
import {
  api,
  at,
  connectMcp,
  createAgent,
  createArea,
  createTask,
  listenLiveEvents,
  signIn,
  textAt,
  workspaceOf,
  type LiveStream,
} from './ai-and-search-kit.ts';

const LIVE = { timeout: 10_000 } as const;

function pageStreamOpened(page: Page): Promise<unknown> {
  return page.waitForResponse((response) => new URL(response.url()).pathname === '/api/events' && response.status() === 200);
}

function changesOf(stream: LiveStream, kind: string): ChangeEvent[] {
  return stream
    .frames()
    .filter((frame) => frame.event === 'change')
    .map((frame) => ChangeEvent.parse(JSON.parse(frame.data)))
    .filter((change) => change.kind === kind);
}

test('[e2e:realtime-agent-creates-task] the open List shows the task the agent creates through MCP, without reloading or waiting for the interval', async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'real-time');
  const first = await createTask(page, ws.id, { listId: area.listId, title: uniqueName('Starting task') });
  const agent = await createAgent(page, ws.id);
  const stream = await listenLiveEvents(context);
  const mcp = await connectMcp(agent.token);
  try {
    const opened = pageStreamOpened(page);
    await page.goto(`/lists/${area.listId}`);
    await opened;
    await expect(page.getByRole('button', { name: first.title, exact: true })).toBeVisible();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const url = page.url();
    const reads: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'GET' && new RegExp(`/lists/${area.listId}/tasks(\\?|$)`).test(request.url())) reads.push(request.url());
    });

    const title = uniqueName('Created by the agent');
    await mcp.call('create_task', { listId: area.listId, title, idempotencyKey: randomUUID() });
    await expect(page.getByRole('button', { name: title, exact: true })).toBeVisible(LIVE);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    expect(page.url()).toBe(url);

    await expect.poll(() => changesOf(stream, 'activity').length, LIVE).toBeGreaterThan(0);
    const frames = stream.frames();
    expect(frames[0]?.event).toBe('ready');
    expect(changesOf(stream, 'activity').every((change) => change.ws === ws.id)).toBe(true);
    expect(JSON.stringify(frames)).not.toContain(title);

    const second = uniqueName('Second from the agent');
    reads.length = 0;
    await mcp.call('create_task', { listId: area.listId, title: second, idempotencyKey: randomUUID() });
    await expect(page.getByRole('button', { name: second, exact: true })).toBeVisible(LIVE);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    expect(reads.length).toBeLessThanOrEqual(2);
  } finally {
    await mcp.close();
    stream.close();
  }
});

test('[e2e:realtime-plan-in-sidebar] the agent proposes a plan through MCP and the "Approvals" count in the sidebar goes up within seconds; approving in another tab brings it down', async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'plan');
  const [one, two] = [
    await createTask(page, ws.id, { listId: area.listId, title: uniqueName('Archive one') }),
    await createTask(page, ws.id, { listId: area.listId, title: uniqueName('Archive two') }),
  ];
  const agent = await createAgent(page, ws.id);
  const stream = await listenLiveEvents(context);
  const mcp = await connectMcp(agent.token);
  try {
    const opened = pageStreamOpened(page);
    await page.goto(`/lists/${area.listId}`);
    await opened;
    const approvals = page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Approvals/ });
    await expect(approvals).toBeVisible();
    const count = async (): Promise<number> => {
      const badge = approvals.getByText(/^\d+$/);
      return (await badge.count()) === 0 ? 0 : Number(await badge.innerText());
    };
    const pending = await count();
    await expect(page.getByRole('button', { name: one.title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: two.title, exact: true })).toBeVisible();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);

    const planTitle = uniqueName('Archive two tasks');
    const proposed = await mcp.call('propose_plan', { kind: 'archive', title: planTitle, taskIds: [one.id, two.id], idempotencyKey: randomUUID() });
    expect(textAt(proposed, 'trace_id')).toMatch(/^[0-9a-f]{32}$/);
    await expect.poll(count, LIVE).toBe(pending + 1);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

    const other = await context.newPage();
    await other.goto('/approvals');
    await other.getByText(planTitle).first().click();
    const approved = other.waitForResponse((response) => response.request().method() === 'POST' && /\/plans\/[^/]+\/approve$/.test(response.url()));
    await other.getByRole('button', { name: 'Approve and apply' }).click();
    expect((await approved).status()).toBe(200);

    await expect.poll(count, LIVE).toBe(pending);
    await expect(page.getByRole('button', { name: one.title, exact: true })).toBeHidden(LIVE);
    await expect(page.getByRole('button', { name: two.title, exact: true })).toBeHidden(LIVE);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

    await expect.poll(() => changesOf(stream, 'plan').length, LIVE).toBeGreaterThanOrEqual(2);
    const text = JSON.stringify(stream.frames());
    for (const secret of [planTitle, one.title, two.title]) expect(text).not.toContain(secret);
    await other.close();
  } finally {
    await mcp.close();
    stream.close();
  }
  expect(at(await api(page, 'GET', `/workspaces/${ws.id}/tasks/${one.ref}`), 'archivedAt')).not.toBeNull();
});

test('[e2e:realtime-session-ended] signing out in another tab drops the first one’s stream, which lands on the expired session screen, with no reconnection loop', async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const calls: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/events') calls.push(request.url());
  });
  const opened = pageStreamOpened(page);
  await page.goto('/');
  await opened;
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
  const before = calls.length;
  expect(before).toBeGreaterThanOrEqual(1);

  const other = await context.newPage();
  await other.goto('/');
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(/\/sign-in/);
  await other.close();

  await expect(page).toHaveURL(/\/state\/session-expired/, { timeout: 40_000 });
  await expect(page.getByText('Your session expired', { exact: true })).toBeVisible();

  const total = calls.length;
  const another = await page.waitForRequest((request) => new URL(request.url()).pathname === '/api/events', { timeout: 5000 }).then(
    () => true,
    () => false,
  );
  expect(another).toBe(false);
  expect(calls).toHaveLength(total);
});
