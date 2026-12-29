import { createAgentActor, createList, createSpace, createWorkspace, insertTaskRow, openTestDb, type TestDb } from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasks } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

async function matches(query: string, text: string): Promise<boolean> {
  const result = await testDb.pool.query<{ matched: boolean }>(
    `SELECT to_tsvector('physalis_pt', $1) @@ plainto_tsquery('physalis_pt', $2) AS matched`,
    [text, query],
  );
  return result.rows[0]?.matched === true;
}

describe('[db:search-no-accent] search configuration physalis_pt', () => {
  it('[db:search-no-accent] "acao" finds "ação" and "ação" finds "acao"', async () => {
    expect(await matches('acao', 'Preparar a ação de lançamento')).toBe(true);
    expect(await matches('ação', 'Preparar a acao de launch')).toBe(true);
  });

  it('[db:search-no-accent] ignores accents and case on both sides, with an accent in any position', async () => {
    expect(await matches('LANCAMENTO', 'Lançamento da versão')).toBe(true);
    expect(await matches('versão', 'versao do launch')).toBe(true);
    expect(await matches('coracao', 'CORAÇÃO')).toBe(true);
  });

  it('[db:search-no-accent] uses the Portuguese stemmer: regular plural and singular forms match', async () => {
    expect(await matches('tarefas', 'uma tarefa pendente')).toBe(true);
    expect(await matches('lançamento', 'os lancamentos de novembro')).toBe(true);
  });

  it('[db:search-no-accent] does not match different words', async () => {
    expect(await matches('relatorio', 'Preparar a ação de lançamento')).toBe(false);
    expect(await matches('acao', 'Preparar o lançamento')).toBe(false);
  });

  it('[db:search-no-accent] finds the task stored by the tsv, and the GIN index serves the query', async () => {
    const workspace = await createWorkspace(testDb.db);
    const actor = await createAgentActor(testDb.db, { workspaceId: workspace.id });
    const space = await createSpace(testDb.db, { workspaceId: workspace.id });
    const { list, notStarted } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: space.id });
    for (const title of ['Revisar ação do cliente', 'Planejar a viagem', 'Ação corretiva do fornecedor']) {
      const { task } = await insertTaskRow(testDb.db, {
        workspaceId: workspace.id,
        authorActorId: actor.id,
        listId: list.id,
        statusId: notStarted.id,
        title,
      });
      await testDb.db
        .update(tasks)
        .set({ tsv: sql`to_tsvector('physalis_pt', ${title})` })
        .where(sql`${tasks.itemId} = ${task.itemId}`);
    }

    const found = await testDb.pool.query<{ title: string }>(
      `SELECT i.title FROM tasks t JOIN items i ON i.workspace_id = t.workspace_id AND i.id = t.item_id
       WHERE t.workspace_id = $1 AND t.tsv @@ plainto_tsquery('physalis_pt', 'acao') ORDER BY i.title`,
      [workspace.id],
    );
    expect(found.rows.map((row) => row.title)).toEqual(['Ação corretiva do fornecedor', 'Revisar ação do cliente']);

    const client = await testDb.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const plan = await client.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT item_id FROM tasks WHERE tsv @@ plainto_tsquery('physalis_pt', 'acao')`,
      );
      expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('tasks_tsv_gin_idx');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('pg_trgm is installed: trigram similarity works', async () => {
    const result = await testDb.pool.query<{ similar: boolean }>(
      `SELECT similarity('launch', 'launches') > 0.5 AS similar`,
    );
    expect(result.rows[0]?.similar).toBe(true);
  });
});
