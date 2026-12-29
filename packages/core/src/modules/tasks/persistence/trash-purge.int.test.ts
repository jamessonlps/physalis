import { WorkspaceId, type TaskOutput } from '@physalis/contracts';
import {
  createAttachment,
  createChecklist,
  createCoreFixture,
  createFavorite,
  createImportJob,
  createImportNote,
  createLink,
  createChatConversation,
  createMutationPlan,
  insertChatMessage,
  createProjectionState,
  createTag,
  createTaskViaCore,
  grantAgentSession,
  holdLock,
  waitFor,
  waitingSessions,
  insertChunkRow,
  insertCommentRow,
  insertFileRow,
  insertNotificationRow,
  insertReminderRow,
  openTestDb,
  tagItem,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { purgeExpiredTrash, workspacesWithExpiredTrash } from './trash-purge.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Purge workspace');
});

const key = () => `purge-${randomUUID()}`;

function create(title: string, parentTaskId?: string, descriptionMd?: string): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...(parentTaskId === undefined ? {} : { parentTaskId }), ...(descriptionMd === undefined ? {} : { descriptionMd }) });
}

async function trash(task: TaskOutput, days = 0): Promise<void> {
  await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key());
  if (days > 0) await age(days, task.id);
}

async function age(days: number, ...ids: string[]): Promise<void> {
  await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = ANY($2::uuid[])`, [String(days), ids]);
}

async function count(sqlText: string, params: unknown[]): Promise<number> {
  const result = await testDb.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${sqlText}`, params);
  return Number(result.rows[0]?.n ?? '0');
}

const present = (id: string) => count('items WHERE id = $1', [id]);

async function dependents(task: TaskOutput, other: TaskOutput) {
  const base = { workspaceId: fx.workspaceId };
  await insertCommentRow(testDb.db, { ...base, itemId: task.id, authorActorId: fx.actorId });
  await createChecklist(testDb.db, { ...base, itemId: task.id, items: [{ text: 'Step' }] });
  const tag = await createTag(testDb.db, { ...base, name: `Tag ${randomUUID().slice(0, 6)}` });
  await tagItem(testDb.db, { ...base, itemId: task.id, tagId: tag.id });
  await createFavorite(testDb.db, { ...base, actorId: fx.actorId, itemId: task.id });
  const reminder = await insertReminderRow(testDb.db, { ...base, itemId: task.id, authorActorId: fx.actorId });
  await insertNotificationRow(testDb.db, { ...base, recipientActorId: fx.actorId, itemId: task.id, reminderId: reminder.id });
  await createLink(testDb.db, { ...base, fromItemId: task.id, toItemId: other.id, authorActorId: fx.actorId });
  await createLink(testDb.db, { ...base, fromItemId: other.id, toItemId: task.id, authorActorId: fx.actorId, kind: 'blocks' });
  const { file } = await insertFileRow(testDb.db, { ...base, authorActorId: fx.actorId, state: 'available', sizeBytes: 10, sha256: 'a'.repeat(64), availableAt: new Date(Date.now() + 60_000) });
  await createAttachment(testDb.db, { ...base, ownerItemId: task.id, fileItemId: file.itemId, authorActorId: fx.actorId });
  await insertChunkRow(testDb.db, { ...base, itemId: task.id });
  await createProjectionState(testDb.db, { ...base, itemId: task.id });
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const job = await createImportJob(testDb.db, { ...base, sessionId: grant.sessionId, agentActorId: fx.agentActorId });
  const note = await createImportNote(testDb.db, { ...base, importJobId: job.id, status: 'imported', targetItemId: task.id, errorCode: null, kind: 'task' });
  await testDb.pool.query('INSERT INTO import_unresolved_links (workspace_id, import_job_id, from_note_id, target) VALUES ($1, $2, $3, $4)', [fx.workspaceId, job.id, note.id, 'target']);
  return { fileId: file.itemId, sessionId: grant.sessionId };
}

const DEPENDENT_TABLES = ['comments', 'checklists', 'item_tags', 'favorites', 'reminders', 'notifications', 'chunks', 'projection_state', 'attachments'] as const;

describe('[core:trash-purge] the purge deletes the expired task with what depends on it', () => {
  it('[core:trash-purge] after 30 days, deletes the task and what depends on it; the attachments become orphans, the chunks disappear and the activity keeps only the ref; before that, it does not delete', async () => {
    const task = await create('Title that must not survive');
    const child = await create('Child', task.id);
    const survivor = await create('Survivor');
    const { fileId } = await dependents(task, survivor);
    await core.addComment(fx.ctx, survivor.id, { bodyMd: 'Comment that stays' }, key());
    await trash(task, 29);

    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
    expect(await present(task.id)).toBe(1);

    await age(31, task.id, child.id);
    const result = await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date());

    expect(result).toEqual({ purged: 2 });
    expect(await present(task.id)).toBe(0);
    expect(await present(child.id)).toBe(0);
    for (const table of DEPENDENT_TABLES) expect(await count(`${table} WHERE workspace_id = $1 AND ${table === 'attachments' ? 'owner_item_id' : 'item_id'} = $2`, [fx.workspaceId, task.id])).toBe(0);
    expect(await count('links WHERE workspace_id = $1 AND (from_item_id = $2 OR to_item_id = $2)', [fx.workspaceId, task.id])).toBe(0);
    expect(await count('import_notes WHERE workspace_id = $1', [fx.workspaceId])).toBe(0);
    expect(await count('import_unresolved_links WHERE workspace_id = $1', [fx.workspaceId])).toBe(0);
    expect(await present(fileId)).toBe(1);
    expect(await count('attachments WHERE workspace_id = $1 AND file_item_id = $2', [fx.workspaceId, fileId])).toBe(0);
    expect(await present(survivor.id)).toBe(1);
    expect(await count('comments WHERE item_id = $1', [survivor.id])).toBe(1);
    expect(await count('activity WHERE workspace_id = $1 AND item_id = ANY($2::uuid[])', [fx.workspaceId, [task.id, child.id]])).toBe(0);
    const rows = await testDb.pool.query<{ operation: string; before: unknown; after: unknown }>(`SELECT operation, before, after FROM activity WHERE workspace_id = $1 AND before ->> 'ref' = $2 ORDER BY created_at, id`, [fx.workspaceId, task.ref]);
    expect(rows.rows.map((row) => row.operation).sort()).toEqual(['create_task', 'delete_task', 'purge_task']);
    expect(rows.rows.every((row) => JSON.stringify(row.before) === JSON.stringify({ ref: task.ref }) && row.after === null)).toBe(true);
    expect(await count(`activity WHERE workspace_id = $1 AND (before::text LIKE '%Title that must not survive%' OR after::text LIKE '%Title that must not survive%')`, [fx.workspaceId])).toBe(0);
    const purge = (await testDb.pool.query<{ actor_id: string }>(`SELECT actor_id FROM activity WHERE workspace_id = $1 AND operation = 'purge_task'`, [fx.workspaceId])).rows;
    expect(purge.map((row) => row.actor_id)).toEqual([fx.actorId, fx.actorId]);
  });

  it('[core:trash-purge] after the purge, no row of the chat, the plans or the idempotency keys keeps the title or the description; the citation and the label keep only the ref, and the live task does not change', async () => {
    const title = 'Confidential task title';
    const description = 'Confidential task description';
    const task = await create(title, undefined, description);
    const survivor = await create("Survivor's title");
    const { sessionId } = await dependents(task, survivor);
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const citation = (n: number, target: { ref: string }, text: string) => ({ n, kind: 'task' as const, ref: target.ref, title: text, revision: 1, excerpt: target.ref === task.ref ? `passage: ${text} ${description}` : 'passage from the survivor', where: 'List', fileId: null });
    const card = (target: { ref: string }, text: string) => ({ ref: target.ref, title: text, statusName: 'To do', statusGroup: 'not_started' as const, priority: null, assigneeName: null, dueDate: null });
    const answer = await insertChatMessage(testDb.db, {
      workspaceId: fx.workspaceId,
      conversationItemId: item.id,
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Answer' },
        { type: 'citations', items: [citation(1, task, title), citation(2, survivor, "Survivor's title")] },
        { type: 'tasks', items: [card(task, title), card(survivor, "Survivor's title")] },
      ],
    });
    await createMutationPlan(testDb.db, {
      workspaceId: fx.workspaceId,
      agentActorId: fx.agentActorId,
      sessionId,
      labels: { tasks: { [task.id]: { ref: task.ref, title }, [survivor.id]: { ref: survivor.ref, title: "Survivor's title" } } },
    });
    await testDb.pool.query(`INSERT INTO idempotency_keys (workspace_id, actor_id, operation, key, request_hash, response) VALUES ($1, $2, 'get_task', 'key-with-the-task', 'h', $3::jsonb), ($1, $2, 'get_task', 'key-of-another', 'h', $4::jsonb)`, [
      fx.workspaceId,
      fx.actorId,
      JSON.stringify({ id: task.id, ref: task.ref, title, descriptionMd: description }),
      JSON.stringify({ id: survivor.id, ref: survivor.ref, title: "Survivor's title" }),
    ]);
    await trash(task, 31);

    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 1 });

    for (const table of ['chat_messages', 'mutation_plans', 'idempotency_keys', 'activity']) {
      expect(await count(`${table} t WHERE t.workspace_id = $1 AND (t::text LIKE $2 OR t::text LIKE $3)`, [fx.workspaceId, `%${title}%`, `%${description}%`]), table).toBe(0);
    }
    const [stored] = (await testDb.pool.query<{ parts: { type: string; items?: { ref: string; title: string; excerpt?: string }[] }[] }>('SELECT parts FROM chat_messages WHERE id = $1', [answer.id])).rows;
    const citations = stored?.parts.find((part) => part.type === 'citations')?.items ?? [];
    expect(citations.map((entry) => [entry.ref, entry.title, entry.excerpt])).toEqual([
      [task.ref, task.ref, task.ref],
      [survivor.ref, "Survivor's title", 'passage from the survivor'],
    ]);
    expect(stored?.parts.find((part) => part.type === 'tasks')?.items?.map((entry) => [entry.ref, entry.title])).toEqual([
      [task.ref, task.ref],
      [survivor.ref, "Survivor's title"],
    ]);
    const [plan] = (await testDb.pool.query<{ labels: { tasks: Record<string, { ref: string; title: string }> } }>('SELECT labels FROM mutation_plans WHERE workspace_id = $1', [fx.workspaceId])).rows;
    expect(plan?.labels.tasks).toEqual({ [task.id]: { ref: task.ref, title: task.ref }, [survivor.id]: { ref: survivor.ref, title: "Survivor's title" } });
    expect(await count(`idempotency_keys WHERE workspace_id = $1 AND key IN ('key-with-the-task')`, [fx.workspaceId])).toBe(0);
    expect(await count(`idempotency_keys WHERE workspace_id = $1 AND key = 'key-of-another'`, [fx.workspaceId])).toBe(1);
    expect(await present(survivor.id)).toBe(1);
  });

  it('[core:trash-purge] releases the marker of the occurrence that vanished, and the live subtask under the expired parent holds the parent', async () => {
    const origin = await create('Source');
    const occurrence = await create('Occurrence');
    await testDb.pool.query('UPDATE tasks SET recurrence_spawned_task_id = $2 WHERE item_id = $1', [origin.id, occurrence.id]);
    await trash(occurrence, 31);
    const mother = await create('Parent');
    const live = await create('Live child', mother.id);
    await testDb.pool.query(`UPDATE items SET deleted_at = now() - interval '40 days', deleted_by_actor_id = $2 WHERE id = $1`, [mother.id, fx.actorId]);

    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 1 });

    expect(await present(occurrence.id)).toBe(0);
    expect(await count('tasks WHERE item_id = $1 AND recurrence_spawned_task_id IS NULL', [origin.id])).toBe(1);
    expect(await present(mother.id)).toBe(1);
    expect(await present(live.id)).toBe(1);
  });

  it('[core:trash-purge] the deleted task without an actor (old data) has the author as the author of the activity, and the workspace only enters the round with an expired task', async () => {
    const task = await create('Old');
    await testDb.pool.query(`UPDATE items SET deleted_at = now() - interval '45 days' WHERE id = $1`, [task.id]);
    const now = new Date();
    expect(await workspacesWithExpiredTrash(testDb.db, now)).toContain(fx.workspaceId);
    expect(await workspacesWithExpiredTrash(testDb.db, new Date(now.getTime() - 20 * 86_400_000))).not.toContain(fx.workspaceId);

    expect((await purgeExpiredTrash(testDb.db, fx.workspaceId, now)).purged).toBe(1);

    expect(await count(`activity WHERE workspace_id = $1 AND operation = 'purge_task' AND actor_id = $2`, [fx.workspaceId, fx.actorId])).toBe(1);
    expect(await workspacesWithExpiredTrash(testDb.db, now)).not.toContain(fx.workspaceId);
  });
});

describe('[core:trash-purge-race] the purge and the restore', () => {
  it('[core:trash-purge-race] the task that a restore holds is not deleted, and a repeated purge does nothing', async () => {
    const task = await create('Restored in the middle');
    await trash(task, 31);
    const restoring = await holdLock(testDb.db, (tx) => tx.execute(sql`UPDATE items SET deleted_at = NULL, deleted_by_actor_id = NULL WHERE id = ${task.id}`));

    const during = await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date());
    await restoring.release();

    expect(during).toEqual({ purged: 0 });
    expect(await present(task.id)).toBe(1);
    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
    expect(await present(task.id)).toBe(1);
  });

  it('[core:trash-purge-race] the restore that commits before the purge locks is not deleted: the age is checked again inside the purge transaction', async () => {
    const task = await create('Restored before the lock');
    await trash(task, 31);
    const restoring = await holdLock(testDb.db, async (tx) => {
      await lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId));
      await tx.execute(sql`UPDATE items SET deleted_at = NULL, deleted_by_actor_id = NULL WHERE id = ${task.id}`);
    });
    const purging = purgeExpiredTrash(testDb.db, fx.workspaceId, new Date());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 1, { timeoutMs: 10_000, description: 'the purge to wait for the structure' });

    await restoring.release();

    expect(await purging).toEqual({ purged: 0 });
    expect(await present(task.id)).toBe(1);
    expect(await count('items WHERE id = $1 AND deleted_at IS NULL', [task.id])).toBe(1);
  });

  it('[core:trash-purge-race] the parent whose subtask is in the hands of another transaction waits for the next round, and then leaves with it; repeating does nothing', async () => {
    const mother = await create('Parent');
    const child = await create('Child', mother.id);
    await trash(mother, 31);
    await age(31, child.id);
    const holder = await holdLock(testDb.db, (tx) => tx.execute(sql`SELECT id FROM items WHERE id = ${child.id} FOR UPDATE`));

    const during = await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date());
    await holder.release();

    expect(during).toEqual({ purged: 0 });
    expect(await present(mother.id)).toBe(1);
    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 2 });
    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 0 });
    expect(await present(child.id)).toBe(0);
  });

  it('[core:trash-purge-race] with the batch smaller than the queue, the leaves come out first and all the families are deleted, without leaving a subtask without a parent', async () => {
    const mothers: TaskOutput[] = [];
    for (let index = 0; index < 4; index += 1) {
      const mother = await create(`Parent ${String(index)}`);
      await create(`Child ${String(index)}a`, mother.id);
      await create(`Child ${String(index)}b`, mother.id);
      mothers.push(mother);
    }
    for (const mother of mothers) await core.deleteTask(fx.ctx, mother.id, { expectedRevision: 1 }, key());
    await testDb.pool.query(`UPDATE items SET deleted_at = now() - interval '31 days' WHERE workspace_id = $1 AND deleted_at IS NOT NULL`, [fx.workspaceId]);

    const result = await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date(), { batchSize: 5 });

    expect(result).toEqual({ purged: 12 });
    expect(await count(`items WHERE workspace_id = $1 AND type = 'task'`, [fx.workspaceId])).toBe(0);
  });
});
