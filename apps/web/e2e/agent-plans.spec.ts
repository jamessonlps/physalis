import { expect, test, type Page } from '@playwright/test';

import {
  Api,
  boolAt,
  createAgentSession,
  createListApi,
  createTaskApi,
  listAt,
  newKey,
  numberAt,
  productSpace,
  rawAt,
  recordAt,
  textAt,
  withMcp,
  type AgentSession,
  type CreatedTask,
  type McpSession,
  signIn,
} from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

async function pendingCount(api: Api): Promise<number> {
  const plans = await api.get(await api.ws('/plans'));
  return numberAt(plans.body, 'pendingCount');
}

async function expectSidebarPending(page: Page, count: number): Promise<void> {
  const link = page.getByRole('complementary', { name: 'Navigation' }).getByRole('link', { name: /^Approvals/ });
  const badge = link.locator('[title$="waiting for you"]');
  if (count === 0) await expect(badge).toHaveCount(0);
  else await expect(badge).toHaveAttribute('title', `${String(count)} waiting for you`);
}

async function prepare(api: Api, taskCount: number): Promise<{ agent: AgentSession; fromList: { id: string; name: string }; toList: { id: string; name: string }; tasks: CreatedTask[] }> {
  const space = await productSpace(api);
  const fromName = uniqueName('Source');
  const toName = uniqueName('Destination');
  const fromList = { id: await createListApi(api, space.id, fromName), name: fromName };
  const toList = { id: await createListApi(api, space.id, toName), name: toName };
  const tasks: CreatedTask[] = [];
  for (let index = 0; index < taskCount; index += 1) tasks.push(await createTaskApi(api, fromList.id, uniqueName(`Task ${String(index + 1)}`)));
  const agent = await createAgentSession(api);
  return { agent, fromList, toList, tasks };
}

async function readTask(api: Api, ref: string): Promise<unknown> {
  const reply = await api.get(await api.ws(`/tasks/${ref}`));
  expect(reply.status).toBe(200);
  return reply.body;
}

async function getPlan(mcp: McpSession, planId: string): Promise<{ plan: Record<string, unknown>; json: string }> {
  const reply = await mcp.callRaw('get_plan', { planId });
  expect(reply.isError, reply.json).toBe(false);
  return { plan: recordAt(reply.fields, 'plan'), json: reply.json };
}

test('[e2e:plan-approved-by-mcp] the agent proposes moving two tasks, the person approves in "Approvals" and the agent reads the applied outcome', async ({ page, request }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const { agent, fromList, toList, tasks } = await prepare(api, 2);
  const [taskA, taskB] = tasks;
  if (taskA === undefined || taskB === undefined) throw new Error('tasks missing');
  const title = uniqueName('Move to the destination');
  const proposeArgs = { kind: 'move', title, taskIds: [taskA.id, taskB.id], toListId: toList.id, idempotencyKey: newKey() };

  await withMcp(agent.token, async (mcp) => {
    const proposed = await mcp.call('propose_plan', proposeArgs);
    const plan = recordAt(proposed, 'plan');
    const planId = textAt(plan, 'id');
    expect(plan).toMatchObject({ state: 'pending', kind: 'move', operationCount: 2 });
    expect(listAt(plan, 'tasks').map((task) => textAt(task, 'ref')).sort()).toEqual([taskA.ref, taskB.ref].sort());
    expect(listAt(plan, 'tasks').map((task) => textAt(task, 'title')).sort()).toEqual([taskA.title, taskB.title].sort());
    expect(boolAt(proposed, 'replayed')).toBe(false);
    expect(textAt(proposed, 'trace_id')).toMatch(/^[0-9a-f]{32}$/);
    const replay = await mcp.call('propose_plan', proposeArgs);
    expect(boolAt(replay, 'replayed')).toBe(true);
    expect(textAt(recordAt(replay, 'plan'), 'id')).toBe(planId);
    for (const task of tasks) expect(textAt(await readTask(api, task.ref), 'listId')).toBe(fromList.id);

    const pending = await getPlan(mcp, planId);
    expect(pending.plan).toMatchObject({ state: 'pending', outcome: null, decidedAt: null });
    expect(pending.json).toContain('"state":"pending"');
    expect(pending.json).toContain(`"ref":"${taskA.ref}"`);
    expect(pending.json).toContain(`"ref":"${taskB.ref}"`);

    const before = await pendingCount(api);
    expect(before).toBeGreaterThanOrEqual(1);
    await page.goto('/');
    const sidebar = page.getByRole('complementary', { name: 'Navigation' });
    await expect(sidebar.getByTitle(`${String(before)} waiting for you`)).toBeVisible();
    await sidebar.getByRole('link', { name: /^Approvals/ }).click();
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible();
    const row = page.locator('li[data-state="pending"]').filter({ hasText: title });
    await expect(row).toContainText(`${agent.agentName} (agent)`);
    await expect(page.locator('li:not([data-state="pending"])').filter({ hasText: title })).toHaveCount(0);

    await row.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/approvals/${planId}$`));
    const review = page.getByRole('region', { name: `Plan: ${title}` });
    await expect(page.getByRole('heading', { name: 'Agent plan', level: 1 })).toBeVisible();
    await expect(review.getByText('Proposed by')).toBeVisible();
    await expect(review).toContainText(agent.agentName);
    await expect(review.getByText('2 operations', { exact: true })).toBeVisible();
    await expect(review.getByText('2 tasks', { exact: true })).toBeVisible();
    const operations = review.locator('[data-slot="plan-operation"]');
    await expect(operations).toHaveCount(2);
    for (const task of tasks) {
      const operation = operations.filter({ hasText: task.ref });
      await expect(operation).toContainText(task.title);
      await expect(operation).toContainText('List');
      await expect(operation).toContainText(fromList.name);
      await expect(operation).toContainText(toList.name);
    }
    await expect(review.getByRole('button', { name: 'Reject plan' })).toBeEnabled();
    await expect(review.getByRole('button', { name: 'Approve and apply' })).toBeEnabled();

    const approved = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/plans/${planId}/approve`));
    await review.getByRole('button', { name: 'Approve and apply' }).click();
    const approval = await approved;
    expect(approval.status()).toBe(200);
    const approvalBody: unknown = await approval.json();
    expect(boolAt(approvalBody, 'changed')).toBe(true);
    expect(textAt(approvalBody, 'plan', 'state')).toBe('applied');
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Plan applied' })).toContainText('All operations were applied.');
    await expect(review.getByRole('status').filter({ hasText: 'Plan applied' })).toBeVisible();
    await expect(review.getByRole('button', { name: 'Approve and apply' })).toHaveCount(0);
    await expect(review.getByRole('button', { name: 'Reject plan' })).toHaveCount(0);
    await expect.poll(() => pendingCount(api)).toBe(before - 1);
    await expectSidebarPending(page, before - 1);

    for (const task of tasks) {
      const moved = await readTask(api, task.ref);
      expect(textAt(moved, 'listId')).toBe(toList.id);
      expect(numberAt(moved, 'revision')).toBe(2);
    }
    await sidebar.getByRole('link', { name: new RegExp(`^${toList.name}`) }).click();
    await expect(page.getByRole('heading', { name: toList.name, level: 1 })).toBeVisible();
    for (const task of tasks) await expect(page.getByRole('button', { name: `${task.ref}: ${task.title}`, exact: true })).toBeVisible();
    await sidebar.getByRole('link', { name: new RegExp(`^${fromList.name}`) }).click();
    await expect(page.getByRole('heading', { name: fromList.name, level: 1 })).toBeVisible();
    for (const task of tasks) await expect(page.getByRole('button', { name: `${task.ref}: ${task.title}`, exact: true })).toHaveCount(0);

    const applied = await getPlan(mcp, planId);
    expect(applied.plan).toMatchObject({ state: 'applied', outcome: { kind: 'applied', operations: 2, tasks: 2, spawnedRefs: [] } });
    expect(rawAt(applied.plan, 'decidedAt')).not.toBeNull();
    expect(applied.json).toContain('"outcome":{"kind":"applied","operations":2,"tasks":2,"spawnedRefs":[]}');
    const again = await mcp.call('propose_plan', proposeArgs);
    expect(boolAt(again, 'replayed')).toBe(true);
    expect(textAt(recordAt(again, 'plan'), 'id')).toBe(planId);

    const denied = await request.post(`/api/workspaces/${await api.workspaceId()}/plans/${planId}/approve`, {
      headers: { Authorization: `Bearer ${agent.token}`, Origin: new URL(page.url()).origin, 'Idempotency-Key': newKey() },
    });
    expect(denied.status()).toBe(401);
  });
});

test('[e2e:plan-in-conflict] the person edits a task after the proposal: approving gives a conflict and nothing is applied', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const { agent, tasks } = await prepare(api, 2);
  const [taskA, taskB] = tasks;
  if (taskA === undefined || taskB === undefined) throw new Error('tasks missing');
  const title = uniqueName('Urgent priority');

  await withMcp(agent.token, async (mcp) => {
    const proposed = await mcp.call('propose_plan', { kind: 'bulk_update', title, taskIds: [taskA.id, taskB.id], changes: { priority: 'urgent' }, idempotencyKey: newKey() });
    const planId = textAt(proposed, 'plan', 'id');

    const edited = await api.patch(await api.ws(`/tasks/${taskB.id}`), { expectedRevision: taskB.revision, changes: { title: `${taskB.title} edited` } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);

    await page.goto(`/approvals/${planId}`);
    const review = page.getByRole('region', { name: `Plan: ${title}` });
    await expect(review.getByRole('button', { name: 'Approve and apply' })).toBeEnabled();
    const approved = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/plans/${planId}/approve`));
    await review.getByRole('button', { name: 'Approve and apply' }).click();
    const approval = await approved;
    expect(approval.status()).toBe(200);
    const approvalBody: unknown = await approval.json();
    expect(textAt(approvalBody, 'plan', 'state')).toBe('conflict');
    expect(boolAt(approvalBody, 'changed')).toBe(true);
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Revision conflict' })).toContainText('A task changed after the plan. Nothing was applied.');
    await expect(review.getByRole('status').filter({ hasText: 'Revision conflict' })).toBeVisible();
    await expect(review.getByText('1 conflict', { exact: true })).toBeVisible();
    await expect(review.locator('[data-slot="plan-operation"]').filter({ hasText: taskB.ref }).getByRole('note')).toContainText('the task went from revision 1 to 2');
    await expect(review.locator('[data-slot="plan-operation"]').filter({ hasText: taskA.ref }).getByRole('note')).toHaveCount(0);

    const [a, b] = [await readTask(api, taskA.ref), await readTask(api, taskB.ref)];
    expect(rawAt(a, 'priority')).toBeNull();
    expect(rawAt(b, 'priority')).toBeNull();
    expect(numberAt(a, 'revision')).toBe(1);
    expect(numberAt(b, 'revision')).toBe(2);

    const conflict = await getPlan(mcp, planId);
    expect(conflict.plan['state']).toBe('conflict');
    const outcome = recordAt(conflict.plan, 'outcome');
    expect(outcome['kind']).toBe('conflict');
    expect(listAt(outcome, 'tasks')).toHaveLength(1);
    expect(listAt(outcome, 'tasks')[0]).toMatchObject({ taskId: taskB.id, expectedRevision: 1, currentRevision: 2 });
    expect(listAt(outcome, 'tasks')[0]).toMatchObject({ ref: taskB.ref, expectedRevision: 1, currentRevision: 2 });
    expect(conflict.json).toContain(`"ref":"${taskB.ref}"`);
    const description = await mcp.toolDescription('get_plan');
    expect(description).toContain('nothing was applied');
    expect(description).toContain('propose a new plan');

    const again = await api.post(await api.ws(`/plans/${planId}/approve`), {});
    expect(again.status).toBe(200);
    expect(boolAt(again.body, 'changed')).toBe(false);
    expect(textAt(again.body, 'plan', 'state')).toBe('conflict');
    expect(numberAt(await readTask(api, taskA.ref), 'revision')).toBe(1);
    expect(numberAt(await readTask(api, taskB.ref), 'revision')).toBe(2);
  });
});

test('[e2e:plan-refused] rejecting keeps the task active, the plan goes to "History" and the agent reads rejected', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const api = new Api(page.request);
  const { agent, tasks } = await prepare(api, 1);
  const [task] = tasks;
  if (task === undefined) throw new Error('task missing');
  const title = uniqueName('Archive the task');

  await withMcp(agent.token, async (mcp) => {
    const proposeKey = newKey();
    const proposed = await mcp.call('propose_plan', { kind: 'archive', title, taskIds: [task.id], idempotencyKey: proposeKey });
    const planId = textAt(proposed, 'plan', 'id');

    const before = await pendingCount(api);
    expect(before).toBeGreaterThanOrEqual(1);
    await page.goto('/approvals');
    const pendingRow = page.locator('li[data-state="pending"]').filter({ hasText: title });
    await expect(pendingRow).toBeVisible();
    await expectSidebarPending(page, before);
    await pendingRow.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/approvals/${planId}$`));
    const review = page.getByRole('region', { name: `Plan: ${title}` });

    const rejected = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/plans/${planId}/reject`));
    await review.getByRole('button', { name: 'Reject plan' }).click();
    const rejection = await rejected;
    expect(rejection.status()).toBe(200);
    const rejectionBody: unknown = await rejection.json();
    expect(textAt(rejectionBody, 'plan', 'state')).toBe('rejected');
    expect(boolAt(rejectionBody, 'changed')).toBe(true);
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Plan rejected' })).toContainText('Nothing was changed.');
    await expect(review.getByRole('status').filter({ hasText: 'Plan rejected' })).toBeVisible();
    await expect(review.getByRole('button', { name: 'Reject plan' })).toHaveCount(0);
    await expect(review.getByRole('button', { name: 'Approve and apply' })).toHaveCount(0);
    await expect.poll(() => pendingCount(api)).toBe(before - 1);
    await expectSidebarPending(page, before - 1);

    await page.getByRole('main').getByRole('link', { name: 'Approvals' }).click();
    await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible();
    await expect(page.locator('li[data-state="pending"]').filter({ hasText: title })).toHaveCount(0);
    const historyRow = page.locator('li[data-state="rejected"]').filter({ hasText: title });
    await expect(historyRow).toBeVisible();
    await expect(historyRow).toContainText('Rejected');

    const kept = await readTask(api, task.ref);
    expect(rawAt(kept, 'archivedAt')).toBeNull();
    expect(numberAt(kept, 'revision')).toBe(1);

    const read = await getPlan(mcp, planId);
    expect(read.plan).toMatchObject({ state: 'rejected', outcome: null });
    expect(rawAt(read.plan, 'decidedAt')).not.toBeNull();
    expect(read.json).toContain('"state":"rejected"');
    expect(await mcp.toolDescription('get_plan')).toContain('Rejected and expired: nothing was changed');
    const again = await mcp.call('propose_plan', { kind: 'archive', title, taskIds: [task.id], idempotencyKey: proposeKey });
    expect(boolAt(again, 'replayed')).toBe(true);
    expect((await getPlan(mcp, planId)).plan['state']).toBe('rejected');
  });
});
