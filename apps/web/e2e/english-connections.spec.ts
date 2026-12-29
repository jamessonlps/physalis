import { expect, test } from '@playwright/test';

import { signIn, uniqueName } from './helpers.ts';

test.use({ locale: 'en-US' });

test('[e2e:connections-in-english] creating and revoking a connection with the interface in English', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signIn(page);
  await page.goto('/settings/connections');
  await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible();
  const name = uniqueName('Laptop');

  await page.getByRole('button', { name: 'Create connection', exact: true }).first().click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Connection name', { exact: true }).fill(name);
  for (const option of ['Read and write', 'Whole workspace', '90 days']) await expect(form.getByRole('radio', { name: new RegExp(`^${option}`) })).toBeChecked();
  await form.getByRole('button', { name: 'Create connection', exact: true }).click();

  const created = page.getByRole('dialog', { name: `Connection created: ${name}` });
  await expect(created).toBeVisible();
  await expect(created.getByText('Copy the token now', { exact: true })).toBeVisible();
  await expect(created.getByRole('tab', { name: 'Claude Code' })).toHaveAttribute('aria-selected', 'true');
  await expect(created.getByText(/claude mcp add .*--header "Authorization: Bearer psp_/)).toBeVisible();
  await created.getByRole('button', { name: 'Copy command', exact: true }).click();
  await expect(page.getByText('Command copied', { exact: true })).toBeVisible();
  await created.getByRole('button', { name: "I've copied it", exact: true }).click();
  await expect(created).toBeHidden();

  await page.getByRole('link', { name: new RegExp(name) }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByText('Expiration', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Expires on (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}$/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible();
  await expect(page.getByText("This connection's agent hasn't written anything yet. Each write opens or continues a period.", { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Revoke connection', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(`Revoke ${name} connection?`);
  await confirm.getByRole('button', { name: 'Revoke connection', exact: true }).click();
  await expect(page.getByText('Connection revoked', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Revoked', { exact: true }).first()).toBeVisible();
});
