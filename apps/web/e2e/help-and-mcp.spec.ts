import { expect, test, type Page } from '@playwright/test';

import { uniqueName } from './helpers.ts';
import { signIn } from './ai-and-search-kit.ts';

async function createToken(page: Page): Promise<string> {
  await page.goto('/settings/connections');
  await page.getByRole('button', { name: 'Create connection' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Create connection' });
  await dialog.getByLabel('Connection name').fill(uniqueName('Connection help'));
  await dialog.getByRole('radio', { name: /^Read-only/ }).click();
  await dialog.getByRole('button', { name: 'Create connection' }).click();
  const secret = (await page.getByLabel('Token', { exact: true }).textContent()) ?? '';
  expect(secret).toMatch(/^psp_/);
  return secret;
}

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'e2e-help', version: '0.0.0' } },
};

test('[e2e:mcp-tokens-help] the "How it works" panel of "Connections" opens and closes with Esc, the token’s command uses the page’s origin plus /mcp, and initialize at that address, with the token and no Origin, answers 200', async ({ page }) => {
  await signIn(page);
  const origin = new URL(page.url()).origin;
  const mcpUrl = `${origin}/mcp`;

  await page.goto('/settings/connections');
  const help = page.getByRole('button', { name: 'How it works', exact: true });
  await help.click();
  const panel = page.getByRole('dialog', { name: 'How it works: Connections' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(`claude mcp add --scope user --transport http physalis ${mcpUrl} --header "Authorization: Bearer <your token>"`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(help).toBeFocused();

  const secret = await createToken(page);
  const command = `claude mcp add --scope user --transport http physalis ${mcpUrl} --header "Authorization: Bearer ${secret}"`;
  await expect(page.locator('pre').filter({ hasText: 'claude mcp add' })).toHaveText(command);
  await page.getByRole('tab', { name: 'Gemini CLI' }).click();
  await expect(page.locator('pre').filter({ hasText: 'gemini mcp add' })).toHaveText(
    `gemini mcp add --scope user --transport http physalis ${mcpUrl} --header "Authorization: Bearer ${secret}"`,
  );
  await page.getByRole('button', { name: "I've copied it" }).click();

  const headers = { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const opened = await page.request.post(mcpUrl, { headers, data: INITIALIZE });
  expect(opened.status()).toBe(200);
  expect(await opened.text()).toContain('"serverInfo"');
  const fromBrowser = await page.request.post(mcpUrl, { headers: { ...headers, Origin: origin }, data: INITIALIZE });
  expect(fromBrowser.status()).toBe(403);
});
