import { expect, test, type Locator, type Page } from '@playwright/test';

import { requireEnv, signIn, taskPanel, uniqueName } from './helpers.ts';
import { createListApi, createTaskApi, openApi, openTaskPanel, postResponse, toastWith } from './organize-api.ts';

const GITHUB_URL = requireEnv('E2E_GITHUB_URL');

function pullRequestsRow(panel: Locator): Locator {
  return panel.locator('[data-slot="pull-requests-property"]');
}

function pullRequestChip(row: Locator, title: string): Locator {
  return row.locator('[data-slot="pull-request-chip"]').filter({ hasText: title });
}

function pullRequestsPopover(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Pull requests', exact: true });
}

function pullRequestListItem(popover: Locator, title: string): Locator {
  return popover.locator('[data-slot="pull-request"]').filter({ hasText: title });
}

test('[e2e:github-pull-requests] the token saved in "Settings > GitHub" is accepted by GitHub; the "Pull requests" property of the task refuses what is not a pull request, links by the link and by owner/repo#n with the state GitHub has (draft and merged), refuses the same one again, unlinks with a notice, and the history says "linked PR" and "unlinked PR"', async ({ page, request }) => {
  test.setTimeout(120_000);
  const run = uniqueName('gh');
  const token = `ghp_e2e_${run.replace(/[^A-Za-z0-9]/g, '')}`;
  const repo = `app-${run.replace(/[^A-Za-z0-9-]/g, '')}`;
  const draftTitle = `Fix the login ${run}`;
  const mergedTitle = `Exports the invoices ${run}`;
  expect((await request.post(`${GITHUB_URL}/__test/token`, { data: { token, login: 'octocat' } })).status()).toBe(204);
  expect((await request.post(`${GITHUB_URL}/__test/pull-request`, { data: { owner: 'octo', repo, number: 42, title: draftTitle, state: 'open', draft: true } })).status()).toBe(204);
  expect(
    (await request.post(`${GITHUB_URL}/__test/pull-request`, { data: { owner: 'octo', repo, number: 43, title: mergedTitle, state: 'closed', mergedAt: '2026-12-16T10:00:00Z' } })).status(),
  ).toBe(204);

  await signIn(page);
  const api = await openApi(page);
  const list = await createListApi(api, `List ${run}`);
  const task = await createTaskApi(api, list.id, `Deliver ${run}`);

  await page.goto('/settings/github');
  await page.getByRole('button', { name: /^(Add|Replace) token$/ }).click();
  await page.getByLabel('Personal GitHub token').fill(token);
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith('/github/credential'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText('Connected as octocat')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Replace token', exact: true })).toBeFocused();

  const pullRequestPosts: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && new URL(outgoing.url()).pathname.endsWith('/pull-requests')) pullRequestPosts.push(outgoing.url());
  });
  const panel = await openTaskPanel(page, list.id, task);
  const row = pullRequestsRow(panel);
  await expect(row.getByText('Pull requests', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Empty' }).click();
  const popover = pullRequestsPopover(page);
  const field = popover.getByRole('textbox', { name: 'Pull request link' });
  await expect(field).toBeFocused();
  await field.fill('https://github.com/octo/app/issues/42');
  await popover.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(popover.getByRole('alert').filter({ hasText: 'This is not a GitHub pull request link.' })).toBeVisible();
  await expect(field).toHaveValue('https://github.com/octo/app/issues/42');
  expect(pullRequestPosts).toEqual([]);

  await field.fill(`https://github.com/octo/${repo}/pull/42`);
  const linked = postResponse(page, '/pull-requests');
  await popover.getByRole('button', { name: 'Link', exact: true }).click();
  expect((await linked).status()).toBe(201);
  expect(pullRequestPosts).toHaveLength(1);
  await expect(field).toHaveValue('');
  await expect(field).toBeFocused();
  const draftChip = pullRequestChip(row, draftTitle);
  await expect(draftChip).toBeVisible({ timeout: 30_000 });
  await expect(draftChip).toHaveAttribute('href', `https://github.com/octo/${repo}/pull/42`);
  await expect(draftChip).toHaveAttribute('data-state', 'draft');
  await expect(pullRequestListItem(popover, draftTitle).getByText('Draft', { exact: true })).toBeVisible();

  await field.fill(`octo/${repo}#43`);
  await popover.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(pullRequestListItem(popover, mergedTitle).getByText('Merged', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(pullRequestChip(row, mergedTitle)).toHaveAttribute('data-state', 'merged');

  await field.fill(`https://github.com/OCTO/${repo}/pull/42/files`);
  await popover.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(popover.getByText('This PR is already linked to this task.')).toBeVisible();
  await field.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(row.getByRole('button', { name: 'Edit pull requests' })).toBeFocused();

  await row.getByRole('button', { name: 'Edit pull requests' }).click();
  await popover.getByRole('button', { name: `Unlink octo/${repo}#43` }).click();
  await expect(toastWith(page, 'PR unlinked', `octo/${repo}#43`)).toBeVisible();
  await expect(pullRequestChip(row, mergedTitle)).toHaveCount(0);
  await expect(pullRequestListItem(popover, mergedTitle)).toHaveCount(0);
  await expect(popover).toBeVisible();
  await page.reload();
  await expect(pullRequestChip(pullRequestsRow(taskPanel(page)), draftTitle)).toBeVisible();
  await expect(pullRequestChip(pullRequestsRow(taskPanel(page)), mergedTitle)).toHaveCount(0);

  await pullRequestsRow(taskPanel(page)).getByRole('button', { name: 'Edit pull requests' }).click();
  await pullRequestsPopover(page).getByRole('button', { name: `Unlink octo/${repo}#42` }).click();
  await expect(pullRequestChip(pullRequestsRow(taskPanel(page)), draftTitle)).toHaveCount(0);
  await expect(pullRequestsPopover(page)).toBeVisible();
  await expect(pullRequestsPopover(page).getByText('No PR linked.', { exact: false })).toBeVisible();
  await expect(pullRequestsPopover(page).getByRole('textbox', { name: 'Pull request link' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(pullRequestsPopover(page)).toHaveCount(0);
  await expect(taskPanel(page)).toBeVisible();
  await expect(pullRequestsRow(taskPanel(page)).getByRole('button', { name: 'Empty' })).toBeFocused();

  await taskPanel(page).getByRole('tab', { name: 'Activity' }).click();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'linked PR' }).filter({ hasText: `octo/${repo}#42` }).first()).toBeVisible();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'unlinked PR' }).filter({ hasText: `octo/${repo}#43` }).first()).toBeVisible();
  await expect(taskPanel(page).locator('li').filter({ hasText: 'unlinked PR' }).filter({ hasText: `octo/${repo}#42` }).first()).toBeVisible();
});
