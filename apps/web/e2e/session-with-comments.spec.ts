import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, test, type Page } from '@playwright/test';

import { assertTextEqualsStructured, signIn } from './docs-and-agents-helpers.ts';
import { addTasks, createList, expectPeriodPage, requireEnv, taskPanel, uniqueName } from './helpers.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textAt(body: unknown, ...path: string[]): string {
  let current: unknown = body;
  for (const key of path) current = isRecord(current) ? current[key] : Array.isArray(current) ? current[Number(key)] : undefined;
  if (typeof current !== 'string') throw new Error(`the response does not carry ${path.join('.')}`);
  return current;
}

async function post(page: Page, path: string, data: unknown): Promise<unknown> {
  const origin = new URL(page.url()).origin;
  const response = await page.request.post(`/api${path}`, { data, headers: { 'Idempotency-Key': randomUUID(), Origin: origin } });
  expect(response.status(), path).toBeLessThan(300);
  return response.json();
}

async function connect(apiUrl: string, token: string) {
  const client = new Client({ name: 'e2e-comments', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${apiUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools();
  return {
    call: async (name: string, args: Record<string, unknown>): Promise<unknown> => {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      const json = assertTextEqualsStructured(result);
      expect(result.isError, `${name}: ${json}`).not.toBe(true);
      return result.structuredContent;
    },
    close: () => client.close(),
  };
}

test('[e2e:session-with-comments] the agent creates a space with an empty list and comments through MCP; the person sees the comment and the write in the work period, undoes, and the comment and the space disappear', async ({ page }) => {
  test.setTimeout(120_000);
  const apiUrl = requireEnv('E2E_API_URL');
  const run = uniqueName('scm');
  const taskTitle = `Task ${run}`;
  const agentName = `Agent ${run}`;
  const sessionName = agentName;
  const spaceName = `Space ${run}`;
  const listName = `List ${run}`;
  const body = `Comment from the agent ${run}: I checked the script.`;

  await signIn(page);
  await createList(page, `Smoke ${run}`);
  const listId = /\/lists\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (listId === undefined) throw new Error('the list route does not carry the id');
  await addTasks(page, [taskTitle]);
  await page.getByRole('button', { name: taskTitle, exact: true }).click();
  await expect(taskPanel(page).getByRole('heading', { name: taskTitle, level: 2 })).toBeVisible();
  const taskUrl = page.url();
  const me: unknown = await (await page.request.get('/api/me')).json();
  const workspaceId = textAt(me, 'workspaces', '0', 'id');
  const token = await post(page, `/workspaces/${workspaceId}/connections`, {
    name: agentName,
    scopes: ['tasks:write', 'structure:write'],
    places: [{ kind: 'workspace' }],
    expiresInDays: 30,
  });
  const connectionId = textAt(token, 'connection', 'id');

  const readRevision = async (id: string): Promise<number> => {
    const response = await page.request.get(`/api/workspaces/${workspaceId}/tasks/${id}`);
    expect(response.status()).toBe(200);
    const body: unknown = await response.json();
    const revision: unknown = isRecord(body) ? body['revision'] : undefined;
    if (typeof revision !== 'number') throw new Error('the task does not carry the revision');
    return revision;
  };

  const mcp = await connect(apiUrl, textAt(token, 'token'));
  let taskId: string;
  let revisionBefore: number;
  try {
    const listed = await mcp.call('list_tasks', { listId });
    const items: unknown[] = isRecord(listed) && Array.isArray(listed['items']) ? listed['items'] : [];
    const task = items.find((item) => textAt(item, 'title') === taskTitle);
    taskId = textAt(task, 'id');
    revisionBefore = await readRevision(taskId);
    const space = await mcp.call('create_space', { name: spaceName, idempotencyKey: randomUUID() });
    await mcp.call('create_list', { spaceId: textAt(space, 'id'), name: listName, idempotencyKey: randomUUID() });
    const comment = await mcp.call('add_comment', { taskId: textAt(task, 'id'), bodyMd: body, idempotencyKey: randomUUID() });
    expect(textAt(comment, 'trace_id')).toMatch(/^[0-9a-f]{32}$/);
    expect(textAt(comment, 'taskRef')).toBe(textAt(task, 'ref'));
    expect(await readRevision(taskId)).toBe(revisionBefore);
  } finally {
    await mcp.close();
  }

  await page.goto(taskUrl);
  const agentComment = taskPanel(page).getByRole('article', { name: new RegExp(`^Comment by ${agentName}`) });
  await expect(agentComment.getByText(body, { exact: true })).toBeVisible();
  await expect(agentComment.getByText(`via connection ${sessionName}`)).toBeVisible();
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  await expect(sidebar.getByText(spaceName)).toBeVisible();

  const periods: unknown = await (await page.request.get(`/api/workspaces/${workspaceId}/agent-sessions?connectionId=${connectionId}`)).json();
  const sessionId = textAt(periods, 'items', '0', 'id');
  await page.goto(`/settings/connections/${connectionId}/periods/${sessionId}`);
  await expectPeriodPage(page, sessionName);
  await expect(page.getByText('Commented', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  await expect(preview.getByRole('region', { name: 'Comments from the period: will be deleted' }).getByText(body)).toBeVisible();
  const containers = preview.getByRole('region', { name: 'Spaces, folders and lists from the period that end up empty: will be archived' });
  await expect(containers.getByText(listName, { exact: true })).toBeVisible();
  await expect(containers.getByText(spaceName, { exact: true })).toBeVisible();
  const undone = page.waitForResponse((response) => response.request().method() === 'POST' && /\/agent-sessions\/[^/]+\/undo$/.test(response.url()));
  await preview.getByRole('button', { name: 'Undo 3 items' }).click();
  expect((await undone).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();
  expect(await readRevision(taskId)).toBe(revisionBefore);

  const comments = page.waitForResponse((response) => response.request().method() === 'GET' && /\/comments(\?|$)/.test(response.url()));
  await page.goto(taskUrl);
  await expect(taskPanel(page).getByRole('heading', { name: taskTitle, level: 2 })).toBeVisible();
  expect((await comments).status()).toBe(200);
  await expect(taskPanel(page).getByText(body)).toHaveCount(0);
  const navigation = page.getByRole('complementary', { name: 'Navigation' });
  await expect(navigation.getByText(`Smoke ${run}`)).toBeVisible();
  await expect(navigation.getByText(spaceName)).toHaveCount(0);
});
