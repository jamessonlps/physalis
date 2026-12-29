import {
  createAgentActor,
  createWorkspace,
  expectPostgresRefusal,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TITLE_MAX_LENGTH } from './schema/columns.ts';

let testDb: TestDb;
let a: { workspaceId: string; actorId: string };
let b: { workspaceId: string; actorId: string };

async function createScope(name: string): Promise<{ workspaceId: string; actorId: string }> {
  const workspace = await createWorkspace(testDb.db, { name });
  const actor = await createAgentActor(testDb.db, { workspaceId: workspace.id });
  return { workspaceId: workspace.id, actorId: actor.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createScope('A');
  b = await createScope('B');
});

afterAll(async () => {
  await testDb.dispose();
});

function itemIn(scope: { workspaceId: string; actorId: string }, overrides: Partial<Parameters<typeof insertItemRow>[1]> = {}) {
  return insertItemRow(testDb.db, { workspaceId: scope.workspaceId, authorActorId: scope.actorId, ...overrides });
}

describe('[db:unique-ref] item ref', () => {
  it('[db:unique-ref] refuses the same ref on two items of the same workspace, of any type', async () => {
    await itemIn(a, { ref: 'TASK-100' });
    await expectPostgresRefusal(itemIn(a, { ref: 'TASK-100', type: 'doc' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'items_workspace_ref_unique',
    });
  });

  it('[db:unique-ref] accepts the same ref in different workspaces', async () => {
    const first = await itemIn(a, { ref: 'TASK-200' });
    const second = await itemIn(b, { ref: 'TASK-200' });
    expect(second.ref).toBe(first.ref);
    expect(second.workspaceId).not.toBe(first.workspaceId);
  });

  it('[db:unique-ref] accepts only refs in the PREFIX-number format, with no leading zero', async () => {
    for (const ref of ['task-1', 'TASK-0', 'TASK-01', 'TASK', '1TASK-1', 'TASK-1 ', '-1']) {
      await expectPostgresRefusal(itemIn(a, { ref }), { code: PG_ERROR.checkViolation, constraint: 'items_ref_check' });
    }
    const ok = await itemIn(a, { ref: 'DOC2-12345' });
    expect(ok.ref).toBe('DOC2-12345');
  });
});

describe('title, revision and lifecycle', () => {
  it('stores the title with accents and accepts exactly 500 characters', async () => {
    const accented = await itemIn(a, { title: 'Café launch' });
    expect(accented.title).toBe('Café launch');
    const longest = await itemIn(a, { title: 'x'.repeat(TITLE_MAX_LENGTH) });
    expect(longest.title).toHaveLength(TITLE_MAX_LENGTH);
  });

  it('refuses an empty title, a title of 501 characters, or one with a space or line break at the ends', async () => {
    for (const title of ['', 'x'.repeat(TITLE_MAX_LENGTH + 1), ' starts with space', 'ends with space ', 'ends with break\n', '\tcom tab']) {
      await expectPostgresRefusal(itemIn(a, { title }), { code: PG_ERROR.checkViolation, constraint: 'items_title_check' });
    }
  });

  it('the revision starts at 1 and does not accept less', async () => {
    const item = await itemIn(a);
    expect(item.revision).toBe(1);
    await expectPostgresRefusal(itemIn(a, { revision: 0 }), {
      code: PG_ERROR.checkViolation,
      constraint: 'items_revision_check',
    });
  });

  it('starts without archiving or deletion, with created and updated filled in', async () => {
    const item = await itemIn(a);
    expect(item.archivedAt).toBeNull();
    expect(item.deletedAt).toBeNull();
    expect(item.createdAt).toBeInstanceOf(Date);
    expect(item.updatedAt).toBeInstanceOf(Date);
  });

  it('accepts all five item types', async () => {
    const created = [];
    for (const type of ['task', 'doc', 'meeting', 'file', 'chat'] as const) created.push(await itemIn(a, { type }));
    expect(created.map((item) => item.type)).toEqual(['task', 'doc', 'meeting', 'file', 'chat']);
  });
});

describe('origin of an imported item', () => {
  it('refuses the same origin (system, account and external ID) twice in the same workspace', async () => {
    const origin = { source: 'obsidian', sourceAccount: 'personal-vault', sourceExternalId: 'note-1' };
    await itemIn(a, origin);
    await expectPostgresRefusal(itemIn(a, origin), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'items_source_unique_idx',
    });
  });

  it('treats a missing account as empty: the same origin without an account is also unique', async () => {
    const origin = { source: 'wispr', sourceExternalId: 'meeting-9' };
    await itemIn(a, origin);
    await expectPostgresRefusal(itemIn(a, origin), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'items_source_unique_idx',
    });
  });

  it('accepts the same external ID in another account, another system or another workspace', async () => {
    await itemIn(a, { source: 'slack', sourceAccount: 'account-1', sourceExternalId: 'msg-1' });
    await itemIn(a, { source: 'slack', sourceAccount: 'account-2', sourceExternalId: 'msg-1' });
    await itemIn(a, { source: 'notion', sourceAccount: 'account-1', sourceExternalId: 'msg-1' });
    await itemIn(b, { source: 'slack', sourceAccount: 'account-1', sourceExternalId: 'msg-1' });
    const none = await itemIn(a);
    expect(none.sourceExternalId).toBeNull();
  });

  it('requires the system and the external ID together, and an account only with a system', async () => {
    for (const origin of [
      { source: 'slack' },
      { sourceExternalId: 'msg-2' },
      { sourceAccount: 'account-1' },
      { sourceAccount: 'account-1', sourceExternalId: 'msg-2' },
    ]) {
      await expectPostgresRefusal(itemIn(a, origin), { code: PG_ERROR.checkViolation, constraint: 'items_source_check' });
    }
  });
});

describe('[db:cross-workspace] item author', () => {
  it('[db:cross-workspace] refuses an author from another workspace and a non-existent author', async () => {
    await expectPostgresRefusal(itemIn(a, { authorActorId: b.actorId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'items_author_fk',
    });
    await expectPostgresRefusal(itemIn(a, { authorActorId: '019a0000-0000-7000-8000-00000000dead' }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'items_author_fk',
    });
  });
});
