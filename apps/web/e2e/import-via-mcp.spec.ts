import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, test, type Page } from '@playwright/test';

import { assertTextEqualsStructured, signIn } from './docs-and-agents-helpers.ts';
import { expectPeriodPage, requireEnv, uniqueName } from './helpers.ts';

const TOP_LEVEL = 50;
const PARENTS_WITH_SUBTASKS = 7;
const SUBTASKS_PER_PARENT = 2;
const SUBTASKS = PARENTS_WITH_SUBTASKS * SUBTASKS_PER_PARENT;
const TOTAL_TASKS = TOP_LEVEL + SUBTASKS;
const DESCRIPTION_LENGTH = 50_000;

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown, what: string): Fields {
  if (!isRecord(value)) throw new Error(`${what} is not an object`);
  return value;
}

function textField(fields: Fields, key: string): string {
  const value = fields[key];
  if (typeof value !== 'string') throw new Error(`the field ${key} is not text`);
  return value;
}

function numberField(fields: Fields, key: string): number {
  const value = fields[key];
  if (typeof value !== 'number') throw new Error(`the field ${key} is not a number`);
  return value;
}

function listField(fields: Fields, key: string): Fields[] {
  const value = fields[key];
  if (!Array.isArray(value)) throw new Error(`the field ${key} is not a list`);
  return value.map((item) => recordOf(item, `an item of ${key}`));
}

function nullableTextField(fields: Fields, key: string): string | null {
  const value = fields[key];
  if (value !== null && typeof value !== 'string') throw new Error(`the field ${key} is neither text nor null`);
  return value;
}

interface Reply {
  readonly isError: boolean;
  readonly fields: Fields;
}

async function connect(apiUrl: string, token: string): Promise<{ call: (name: string, args: Fields) => Promise<Reply>; close: () => Promise<void> }> {
  const client = new Client({ name: 'e2e-import', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${apiUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools();
  return {
    call: async (name, args) => {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      assertTextEqualsStructured(result);
      return { isError: result.isError === true, fields: recordOf(result.structuredContent, `the response of ${name}`) };
    },
    close: () => client.close(),
  };
}

type McpClient = Awaited<ReturnType<typeof connect>>;

async function readAll(mcp: McpClient, listId: string, showClosed: boolean): Promise<{ top: number; subtasks: number; titles: string[] }> {
  let cursor: string | null = null;
  let top = 0;
  let subtasks = 0;
  const titles: string[] = [];
  do {
    const reply = await mcp.call('list_tasks', { listId, limit: 100, filters: { showClosed }, ...(cursor === null ? {} : { cursor }) });
    expect(reply.isError).toBe(false);
    for (const item of listField(reply.fields, 'items')) {
      top += 1;
      titles.push(textField(item, 'title'));
      subtasks += numberField(recordOf(item['subtasks'], 'subtasks'), 'total');
    }
    cursor = nullableTextField(reply.fields, 'nextCursor');
  } while (cursor !== null);
  return { top, subtasks, titles };
}

function importKey(run: string, notePath: string, index: number): string {
  const hash = createHash('sha256').update(notePath, 'utf8').digest('hex').slice(0, 24);
  const key = `${run.replaceAll(' ', '-')}:${hash}:${String(index)}`;
  expect(key).toMatch(/^[\x21-\x7e]{1,200}$/);
  return key;
}

async function createStructure(page: Page, names: { space: string; folder: string; list: string }): Promise<string> {
  await page.getByRole('button', { name: 'New space' }).click();
  await page.getByRole('textbox', { name: 'Space name' }).fill(names.space);
  await page.getByRole('button', { name: 'Create space' }).click();
  await page.getByRole('button', { name: `Actions for ${names.space}` }).click();
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByRole('textbox', { name: 'Folder name' }).fill(names.folder);
  await page.getByRole('button', { name: 'Create folder' }).click();
  await page.getByRole('button', { name: `Actions for ${names.folder}` }).click();
  await page.getByRole('menuitem', { name: 'New list' }).click();
  await page.getByRole('textbox', { name: 'List name' }).fill(names.list);
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.getByRole('heading', { name: names.list, level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/\/lists\/[0-9a-f-]{36}/);
  const id = /\/lists\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (id === undefined) throw new Error('the list route does not carry the id');
  return id;
}

async function createConnection(page: Page, input: { name: string; list: string }): Promise<string> {
  await page.goto('/settings/connections');
  await page.getByRole('button', { name: 'Create connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create connection' });
  await dialog.getByLabel('Connection name').fill(input.name);
  await dialog.getByRole('radio', { name: /^Custom/ }).click();
  await expect(dialog.getByRole('checkbox', { name: /^Create and edit tasks/ })).toBeChecked();
  await dialog.getByRole('radio', { name: /^Chosen places/ }).click();
  await dialog.getByRole('button', { name: 'Add place' }).click();
  await page.getByRole('option', { name: new RegExp(input.list) }).click();
  await expect(dialog.getByRole('radio', { name: /^90 days/ })).toBeChecked();
  await dialog.getByRole('button', { name: 'Create connection' }).click();
  const secret = (await page.getByLabel('Token', { exact: true }).textContent()) ?? '';
  expect(secret).toMatch(/^psp_/);
  await page.getByRole('button', { name: "I've copied it" }).click();
  return secret;
}

async function latestPeriodOf(page: Page, connectionName: string): Promise<{ connectionId: string; periodId: string }> {
  const me = recordOf(await (await page.request.get('/api/me')).json(), 'o /me');
  const workspace = recordOf(listField(me, 'workspaces')[0], 'o workspace');
  const workspaceId = textField(workspace, 'id');
  const connections = recordOf(await (await page.request.get(`/api/workspaces/${workspaceId}/connections`)).json(), 'the connections');
  const connection = listField(connections, 'items').find((item) => item['name'] === connectionName);
  if (connection === undefined) throw new Error('the connection is not listed');
  const connectionId = textField(connection, 'id');
  const periods = recordOf(
    await (await page.request.get(`/api/workspaces/${workspaceId}/agent-sessions?connectionId=${connectionId}`)).json(),
    'the periods',
  );
  const [period] = listField(periods, 'items');
  if (period === undefined) throw new Error('the connection has no work period');
  return { connectionId, periodId: textField(period, 'id') };
}

function longDescription(term: string): string {
  const head = `# Long note ${term}\n\n`;
  const body = Array.from({ length: 2000 }, (_, index) => `- item ${String(index)} of the note, with **emphasis** and [[wikilink]] becoming text\n`).join('');
  return (head + body).slice(0, DESCRIPTION_LENGTH).padEnd(DESCRIPTION_LENGTH, '.');
}

test('[e2e:import-by-mcp] [e2e:session-totals] imports 64 tasks through MCP, checks in the interface, refuses what the connection does not allow and undoes without deleting the structure', async ({ page }) => {
  test.setTimeout(180_000);
  const apiUrl = requireEnv('E2E_API_URL');
  const run = uniqueName('imp');
  const names = { space: `Space ${run}`, folder: `Folder ${run}`, list: `List ${run}` };
  const connectionName = `Import ${run}`;
  const term = `zq${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const description = longDescription(term);
  expect(description).toHaveLength(DESCRIPTION_LENGTH);

  await signIn(page);
  const listId = await createStructure(page, names);
  const token = await createConnection(page, { name: connectionName, list: names.list });

  const mcp = await connect(apiUrl, token);
  try {
    const first = await mcp.call('list_tasks', { listId });
    expect(first.isError).toBe(false);
    expect(numberField(first.fields, 'total')).toBe(0);
    const statuses = listField(first.fields, 'statuses').map((status) => ({ id: textField(status, 'id'), name: textField(status, 'name'), group: textField(status, 'group') }));
    expect(statuses.map((status) => status.group)).toEqual(['not_started', 'active', 'closed']);
    const closed = statuses.find((status) => status.group === 'closed');
    if (closed === undefined) throw new Error('the list has no status in the closed group');

    const created: { id: string; ref: string; title: string; revision: number }[] = [];
    const notePath = `Projects/${run}.md`;
    for (let index = 0; index < TOP_LEVEL; index += 1) {
      const title = `Task ${String(index + 1).padStart(2, '0')} ${run}`;
      const args: Fields = { listId, title, idempotencyKey: importKey(run, notePath, index) };
      if (index === 0) args['descriptionMd'] = description;
      if (index === 1) args['statusId'] = closed.id;
      const reply = await mcp.call('create_task', args);
      expect(reply.isError, `create_task ${title}: ${JSON.stringify(reply.fields)}`).toBe(false);
      expect(reply.fields['replayed']).toBe(false);
      created.push({ id: textField(reply.fields, 'id'), ref: textField(reply.fields, 'ref'), title, revision: numberField(reply.fields, 'revision') });
    }
    const [longTask, closedTask] = [created[0], created[1]];
    if (longTask === undefined || closedTask === undefined) throw new Error('created tasks missing');
    let subtaskIndex = TOP_LEVEL;
    for (const parent of created.slice(2, 2 + PARENTS_WITH_SUBTASKS)) {
      for (let child = 0; child < SUBTASKS_PER_PARENT; child += 1) {
        const reply = await mcp.call('create_task', {
          listId,
          title: `Subtask ${String(child + 1)} of ${parent.ref} ${run}`,
          parentTaskId: parent.id,
          idempotencyKey: importKey(run, notePath, subtaskIndex),
        });
        expect(reply.isError, JSON.stringify(reply.fields)).toBe(false);
        subtaskIndex += 1;
      }
    }

    const replay = await mcp.call('create_task', { listId, title: longTask.title, descriptionMd: description, idempotencyKey: importKey(run, notePath, 0) });
    expect(replay.isError).toBe(false);
    expect(replay.fields['replayed']).toBe(true);
    expect(textField(replay.fields, 'id')).toBe(longTask.id);

    const updated = await mcp.call('update_task', {
      taskId: closedTask.id,
      expectedRevision: closedTask.revision,
      changes: { priority: 'high' },
      idempotencyKey: importKey(run, notePath, 1000),
    });
    expect(updated.isError, JSON.stringify(updated.fields)).toBe(false);
    const withoutScope = await mcp.call('create_doc', {
      title: `Doc ${run}`,
      location: { kind: 'list', id: listId },
      idempotencyKey: importKey(run, notePath, 1001),
    });
    expect(withoutScope.isError).toBe(true);
    const failure = recordOf(withoutScope.fields['error'], 'the permission error');
    expect(failure['code']).toBe('forbidden');
    expect(recordOf(failure['details'], 'the error details')).toMatchObject({ scope: 'docs:write' });

    const open = await readAll(mcp, listId, false);
    expect(open.top).toBe(TOP_LEVEL - 1);
    expect(open.titles).not.toContain(closedTask.title);
    const everything = await readAll(mcp, listId, true);
    expect(everything.top).toBe(TOP_LEVEL);
    expect(everything.top + everything.subtasks).toBe(TOTAL_TASKS);

    let rebuilt = '';
    let pages = 0;
    let cursor: string | null = null;
    do {
      const reply = await mcp.call('get_item', { ref: longTask.ref, ...(cursor === null ? {} : { cursor }) });
      expect(reply.isError).toBe(false);
      const item = recordOf(reply.fields['item'], 'o item');
      expect(numberField(item, 'descriptionLength')).toBe(DESCRIPTION_LENGTH);
      expect(numberField(item, 'descriptionOffset')).toBe(rebuilt.length);
      rebuilt += textField(item, 'descriptionMd');
      cursor = nullableTextField(reply.fields, 'nextCursor');
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBeGreaterThan(1);
    expect(rebuilt).toBe(description);
  } finally {
    await mcp.close();
  }

  const { connectionId, periodId } = await latestPeriodOf(page, connectionName);
  const periodPath = `/settings/connections/${connectionId}/periods/${periodId}`;
  await page.goto(periodPath);
  await expectPeriodPage(page, connectionName);
  await expect(page.getByText('Period in progress')).toBeVisible();
  const older = page.getByRole('button', { name: 'View older writes' });
  await expect(older).toBeVisible();
  await expect(page.getByText(`${String(TOTAL_TASKS)} items created and 1 change`)).toBeVisible();
  await older.click();
  await expect(older).toHaveCount(0);
  await expect(page.getByText(`${String(TOTAL_TASKS)} items created and 1 change`)).toBeVisible();

  await page.goto(`/lists/${listId}`);
  await expect(page.getByRole('button', { name: `Task 03 ${run}`, exact: true })).toBeVisible();
  await page.goto('/search');
  await page.getByPlaceholder('Title, description, or ref, such as TASK-118').fill(term);
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results.getByRole('button', { name: `Task 01 ${run}`, exact: true })).toBeVisible();

  await page.goto(periodPath);
  await page.getByRole('button', { name: 'Undo period' }).click();
  const preview = page.getByRole('dialog', { name: /^Undo .*'s period/ });
  const toArchive = preview.getByRole('region', { name: 'Created in the period: will be archived' });
  await expect(toArchive).toBeVisible();
  await expect(toArchive.getByRole('heading', { level: 3 })).toContainText(String(TOTAL_TASKS));
  await preview.getByRole('button', { name: `Undo ${String(TOTAL_TASKS)} items` }).click();
  await expect(page.getByRole('button', { name: 'Period undone' })).toBeDisabled();

  await page.goto(`/lists/${listId}`);
  await expect(page.getByRole('heading', { name: names.list, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: `Task 03 ${run}`, exact: true })).toHaveCount(0);
  await page.goto('/search');
  const searched = page.waitForResponse((response) => response.request().method() === 'GET' && /\/workspaces\/[^/]+\/search\?/.test(response.url()) && new URL(response.url()).searchParams.get('q') === term);
  await page.getByPlaceholder('Title, description, or ref, such as TASK-118').fill(term);
  expect((await searched).status()).toBe(200);
  await expect(page.getByRole('region', { name: 'Results' }).getByRole('button')).toHaveCount(0);
  const sidebar = page.getByRole('complementary', { name: 'Navigation' });
  await expect(sidebar.getByText(names.space)).toBeVisible();
  await expect(sidebar.getByText(names.folder)).toBeVisible();
  await expect(sidebar.getByText(names.list)).toBeVisible();

  const after = await connect(apiUrl, token);
  try {
    const empty = await readAll(after, listId, true);
    expect(empty).toEqual({ top: 0, subtasks: 0, titles: [] });
    const found = await after.call('search', { q: term });
    expect(found.isError).toBe(false);
    expect(listField(found.fields, 'items')).toEqual([]);
  } finally {
    await after.close();
  }
});
