import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

import {
  aiBudgets,
  api,
  askInChat,
  at,
  chatPanel,
  connectMcp,
  createAgent,
  createArea,
  createTask,
  escapeRegExp,
  listAt,
  numberAt,
  openChat,
  setSpacePolicy,
  signIn,
  textAt,
  token,
  workspaceOf,
} from './ai-and-search-kit.ts';

test('[e2e:ai-limits-panel] "Settings > AI" lists the fake providers with the environment ceiling and the read-only note, and the page reloads the same as the API', async ({ page }) => {
  await signIn(page);
  const ws = await workspaceOf(page);

  await page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Settings/ }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'AI', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
  await expect(page.getByRole('heading', { name: 'AI', level: 1 })).toBeVisible();

  const checkPage = async (): Promise<void> => {
    const providers = page.locator('[data-slot="ai-provider"]');
    await expect(providers).toHaveCount(2);
    const [cloud, local] = [providers.nth(0), providers.nth(1)];
    await expect(cloud.getByRole('heading', { name: 'Test provider', exact: true })).toBeVisible();
    await expect(cloud.getByText('Cloud', { exact: true })).toBeVisible();
    await expect(local.getByRole('heading', { name: 'Local test provider', exact: true })).toBeVisible();
    await expect(local.getByText('Local', { exact: true })).toBeVisible();
    for (const row of [cloud, local]) {
      await expect(row.getByText('Available', { exact: true })).toBeVisible();
      await expect(row.getByText("This provider's key is missing in the server environment")).toHaveCount(0);
      await expect(row.getByText('The Ollama address is missing in the server environment')).toHaveCount(0);
    }
    await expect(cloud.getByText('Test reply', { exact: true })).toBeVisible();
    await expect(cloud.getByText('Test embedding', { exact: true })).toBeVisible();
    await expect(local.getByText('Local test reply', { exact: true })).toBeVisible();
    await expect(local.getByText('Local test embedding', { exact: true })).toBeVisible();
    const budgets = await aiBudgets(page, ws.id);
    for (const [row, id, name] of [
      [cloud, 'fake', 'Test provider'],
      [local, 'fake_local', 'Local test provider'],
    ] as const) {
      const budget = budgets[id];
      if (budget === undefined) throw new Error(`the provider ${id} is not in the list`);
      const calls = budget.calls === 1 ? '1 call' : `${String(budget.calls)} calls`;
      await expect(row.getByText(new RegExp(`^\\$[\\d.,]+ of \\$5\\.00 today · ${calls} · resets at midnight$`))).toBeVisible();
      await expect(row.getByRole('progressbar', { name: `Today's spending: ${name}` })).toBeVisible();
      await expect(row.getByText("Today's limit was reached.", { exact: false })).toHaveCount(0);
    }
    await expect(page.getByText('No provider is set up')).toHaveCount(0);
    await expect(page.getByText("Limits and keys only change in the server environment; here they're read-only.")).toBeVisible();
    await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0);
    await expect(page.getByRole('main').getByRole('spinbutton')).toHaveCount(0);
  };
  await checkPage();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'AI', level: 1 })).toBeVisible();
  await checkPage();

  const body = await api(page, 'GET', `/workspaces/${ws.id}/ai/providers`);
  const providers = listAt(body, 'providers');
  expect(providers.map((provider) => textAt(provider, 'id'))).toEqual(['fake', 'fake_local']);
  for (const provider of providers) {
    expect(at(provider, 'unavailable')).toBeNull();
    expect(numberAt(provider, 'budget', 'limitMicros')).toBe(5_000_000);
    expect(numberAt(provider, 'budget', 'maxInFlight')).toBe(3);
    expect(numberAt(provider, 'budget', 'inFlight')).toBe(0);
  }
  expect(textAt(body, 'secretsKey')).toBe('configured');
  expect(textAt(body, 'mode')).toBe('fake');
  expect(valuesLookingLikeKeys(body)).toEqual([]);
});

function stringValues(body: unknown): string[] {
  if (typeof body === 'string') return [body];
  if (Array.isArray(body)) return body.flatMap(stringValues);
  if (typeof body === 'object' && body !== null) return Object.values(body).flatMap(stringValues);
  return [];
}

function valuesLookingLikeKeys(body: unknown): string[] {
  const keyPrefix = /^(sk|key|AIza|psp)[-_A-Za-z0-9]{12,}$/;
  const longToken = /^[A-Za-z0-9_+/=-]{32,}$/;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  return stringValues(body).filter((value) => keyPrefix.test(value) || (longToken.test(value) && !uuid.test(value)));
}

test('[e2e:ai-local-only-space] turning "Local only" on in a space persists, hides the space from MCP, turning it off asks for confirmation and "Keep local only" does not save', async ({ page }) => {
  test.slow();
  const tag = token();
  await signIn(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'so-local');
  const outside = await createArea(page, ws.id, 'outside');
  const word = `Quasar${tag}`;
  const inside = await createTask(page, ws.id, { listId: area.listId, title: `${word} inside` });
  const other = await createTask(page, ws.id, { listId: outside.listId, title: `${word} outside` });
  const agent = await createAgent(page, ws.id);
  const mcp = await connectMcp(agent.token);
  const policies: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith(`/spaces/${area.spaceId}/ai-policy`)) policies.push(request.postDataJSON());
  });

  const found = async (): Promise<string[]> => listAt(await mcp.call('search', { q: word }), 'items').map((hit) => textAt(hit, 'title')).sort();

  try {
    await page.goto('/settings/ai');
    const toggle = page.getByRole('switch', { name: new RegExp(`Local only\\s*·\\s*${escapeRegExp(area.spaceName)}`) });
    await expect(toggle).not.toBeChecked();
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith(`/spaces/${area.spaceId}/ai-policy`));
    await toggle.click();
    expect((await saved).status()).toBe(200);
    expect(policies).toEqual([{ aiPolicy: 'local_only' }]);
    await expect(toggle).toBeChecked();
    await expect(page.getByText("This space's content doesn't go to cloud providers or show up for external agents over MCP.").first()).toBeVisible();
    await page.reload();
    await expect(toggle).toBeChecked();

    expect(await found()).toEqual([`${word} outside`]);
    expect(JSON.stringify(await mcp.callError('get_item', { ref: inside.ref }))).toContain('not_found');
    expect(textAt(await mcp.call('get_item', { ref: other.ref }), 'item', 'ref')).toBe(other.ref);

    await toggle.click();
    const dialog = page.getByRole('alertdialog', { name: `Allow cloud in space ${area.spaceName}?` });
    await expect(dialog.getByText("This space's content can go to cloud providers and show up for external agents over MCP again.")).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep local only' }).click();
    await expect(dialog).toBeHidden();
    await expect(toggle).toBeChecked();
    expect(policies).toHaveLength(1);

    await toggle.click();
    const released = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith(`/spaces/${area.spaceId}/ai-policy`));
    await dialog.getByRole('button', { name: 'Allow', exact: true }).click();
    expect((await released).status()).toBe(200);
    expect(policies).toEqual([{ aiPolicy: 'local_only' }, { aiPolicy: 'allowed' }]);
    await page.reload();
    await expect(toggle).not.toBeChecked();
    expect(await found()).toEqual([`${word} inside`, `${word} outside`]);
    expect(textAt(await mcp.call('get_item', { ref: inside.ref }), 'item', 'ref')).toBe(inside.ref);
  } finally {
    await setSpacePolicy(page, ws.id, area.spaceId, 'allowed');
    await mcp.close();
  }
});

function jsonOf(value: unknown): unknown {
  return value;
}

interface CredentialState {
  readonly kind: 'key' | 'url';
  readonly state: 'missing' | 'configured' | 'unreadable';
  readonly source: 'workspace' | 'environment' | null;
  readonly setAt: string | null;
}

async function showClaudeCard(page: Page): Promise<{ readonly current: () => CredentialState }> {
  let credential: CredentialState = { kind: 'key', state: 'missing', source: null, setAt: null };
  await page.route('**/api/workspaces/*/ai/providers/anthropic/credential', async (route) => {
    const response = await route.fetch();
    if (response.ok()) {
      const body: unknown = await response.json();
      const configured = textAt(body, 'credential', 'state') === 'configured';
      const setAt = at(body, 'credential', 'setAt');
      credential = { kind: 'key', state: configured ? 'configured' : 'missing', source: configured ? 'workspace' : null, setAt: typeof setAt === 'string' ? setAt : null };
    }
    return route.fulfill({ response });
  });
  await page.route('**/api/workspaces/*/ai/providers', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const body: unknown = await response.json();
    const first = listAt(body, 'providers')[0];
    const claude = {
      id: 'anthropic',
      name: 'Claude',
      kind: 'cloud',
      unavailable: credential.state === 'configured' ? null : 'missing_key',
      credential,
      models: [{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', description: 'Fast, for short questions', purpose: 'chat' }],
      budget: at(first, 'budget'),
    };
    const providers = [...listAt(body, 'providers'), claude];
    return route.fulfill({ response, json: { ...(typeof body === 'object' && body !== null ? body : {}), providers } });
  });
  return { current: () => credential };
}

test('[e2e:ai-key-registered] registering a random key for Claude shows "Key added on <date>" with the field empty, the key does not appear on the page or in the providers response, and removing returns to the previous state', async ({ page }) => {
  const secret = `sk-ant-${randomBytes(24).toString('hex')}`;
  await signIn(page);
  const ws = await workspaceOf(page);
  await showClaudeCard(page);
  const writes: { method: string; body: unknown; key: string | undefined; url: string }[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.url().includes('/ai/providers/anthropic/credential')) {
      writes.push({ method: request.method(), body: jsonOf(request.postDataJSON()), key: request.headers()['idempotency-key'], url: new URL(request.url()).pathname });
    }
  });

  try {
    await page.goto('/settings/ai');
    const card = page.locator('[data-slot="ai-provider"][data-provider="anthropic"]');
    await expect(card.getByRole('heading', { name: 'Claude', exact: true })).toBeVisible();
    await expect(card.getByText('No key', { exact: true })).toBeVisible();
    await expect(card.getByText("This provider's key is missing", { exact: true })).toBeVisible();

    await card.getByRole('button', { name: 'Add key' }).click();
    await card.getByLabel('Claude key').fill(secret);
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/ai/providers/anthropic/credential'));
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(200);
    const setAt = textAt(await response.json(), 'credential', 'setAt');
    const added = new Date(setAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Sao_Paulo' });
    await expect(card.getByText(`Key added on ${added}`, { exact: true })).toBeVisible();
    await expect(card.getByText('Available', { exact: true })).toBeVisible();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method: 'PUT', body: { secret }, url: `/api/workspaces/${ws.id}/ai/providers/anthropic/credential` });
    expect(writes[0]?.key).toMatch(/^[0-9a-f-]{36}$/);

    await card.getByRole('button', { name: 'Replace key' }).click();
    await expect(card.getByLabel('Claude key')).toHaveValue('');
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('body')).not.toContainText(secret);
    expect(await page.content()).not.toContain(secret);
    expect(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))).not.toContain(secret);

    const body = await api(page, 'GET', `/workspaces/${ws.id}/ai/providers`);
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(valuesLookingLikeKeys(body)).toEqual([]);

    await page.reload();
    await expect(card.getByText(/^Key added on [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(secret);

    await card.getByRole('button', { name: 'Remove key' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove the key for Claude?' });
    const removed = page.waitForResponse((reply) => reply.request().method() === 'DELETE' && reply.url().endsWith('/ai/providers/anthropic/credential'));
    await dialog.getByRole('button', { name: 'Remove key' }).click();
    expect((await removed).status()).toBe(200);
    await expect(card.getByText('No key', { exact: true })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Add key' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Remove key' })).toHaveCount(0);
    expect(writes.map((write) => write.method)).toEqual(['PUT', 'DELETE']);
    expect(writes[1]?.key).toMatch(/^[0-9a-f-]{36}$/);
  } finally {
    await api(page, 'DELETE', `/workspaces/${ws.id}/ai/providers/anthropic/credential`);
  }
});

test('[e2e:ai-workspace-model] choosing the fake cloud model in "AI actions model" saves and shows the workspace origin, and the new chat starts with that model', async ({ page }) => {
  await signIn(page);
  const ws = await workspaceOf(page);
  await api(page, 'PUT', `/workspaces/${ws.id}/ai/app-models`, { cloud: null, local: null });
  const writes: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith('/ai/app-models')) writes.push(request.postDataJSON());
  });

  try {
    await page.goto('/settings/ai');
    const section = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save models' }) });
    await expect(section.getByText('In use: Test reply, the server default.')).toBeVisible();
    await expect(section.getByRole('button', { name: 'Save models' })).toBeDisabled();

    await section.getByRole('combobox', { name: 'Cloud' }).click();
    await page.getByRole('option', { name: 'Test reply', exact: true }).click();
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/ai/app-models'));
    await section.getByRole('button', { name: 'Save models' }).click();
    expect((await saved).status()).toBe(200);
    expect(writes).toEqual([{ cloud: { provider: 'fake', model: 'fake-chat' }, local: null }]);
    await expect(section.getByText('In use: Test reply, chosen by you.')).toBeVisible();

    const body = await api(page, 'GET', `/workspaces/${ws.id}/ai/providers`);
    expect(at(body, 'appModels', 'cloud')).toEqual({ ref: { provider: 'fake', model: 'fake-chat' }, source: 'workspace' });
    await page.reload();
    await expect(section.getByText('In use: Test reply, chosen by you.')).toBeVisible();

    await page.goto('/');
    await openChat(page);
    await expect(chatPanel(page).getByRole('button', { name: /^Model: .*Test reply/ })).toBeVisible();
    const sent = page.waitForRequest((request) => request.method() === 'POST' && /\/chat\/messages$/.test(request.url()));
    await askInChat(page, 'Which model is this conversation using?');
    const questionBody = jsonOf((await sent).postDataJSON());
    expect(at(questionBody, 'provider')).toBe('fake');
    expect(at(questionBody, 'model')).toBe('fake-chat');
  } finally {
    await api(page, 'PUT', `/workspaces/${ws.id}/ai/app-models`, { cloud: null, local: null });
  }
});
