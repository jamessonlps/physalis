import { createUserActor, createWorkspace, openTestDb, queryRows } from '@physalis/testing';
import { describe, expect, it } from 'vitest';

const COLUMNS = ['brain_edit_tasks', 'brain_attach_files', 'brain_edit_docs', 'brain_archive_docs', 'brain_structure'] as const;

describe('[db:brain-ability-columns] the Brain ability columns of ai_settings', () => {
  it('[db:brain-ability-columns] a new row has the five groups on, each one can be turned off, and a column refuses null', async () => {
    const testDb = await openTestDb();
    try {
      const url = testDb.connectionString;
      const workspace = await createWorkspace(testDb.db);
      const { actor } = await createUserActor(testDb.db, { workspaceId: workspace.id });
      await queryRows(url, `INSERT INTO ai_settings (workspace_id, updated_by_actor_id) VALUES ($1, $2)`, [workspace.id, actor.id]);
      const read = async () => (await queryRows(url, `SELECT ${COLUMNS.join(', ')} FROM ai_settings WHERE workspace_id = $1`, [workspace.id]))[0];

      const allOn = Object.fromEntries(COLUMNS.map((column) => [column, true]));
      expect(await read()).toEqual(allOn);
      for (const column of COLUMNS) {
        await expect(queryRows(url, `UPDATE ai_settings SET ${column} = NULL WHERE workspace_id = $1`, [workspace.id])).rejects.toThrow(/null value in column/);
      }
      await queryRows(url, `UPDATE ai_settings SET brain_structure = false WHERE workspace_id = $1`, [workspace.id]);
      expect(await read()).toEqual({ ...allOn, brain_structure: false });
    } finally {
      await testDb.dispose();
    }
  });
});
