import { randomBytes } from 'node:crypto';
import { setPassword } from '@physalis/core/testing';
import { createConnection, users, workspaceMembers } from '@physalis/db';
import { eq } from 'drizzle-orm';
import { createCoreFixture } from './core-fixtures.ts';
import { createFolder, createList } from './factories.ts';
import { archiveTask, deleteTask } from './read-fixtures.ts';
import { createTaskViaCore } from './task-factory.ts';

export interface RestoreSeed {
  readonly tasks: number;
  readonly workspaceIds: readonly string[];
  readonly email: string;
  readonly password: string;
  readonly longDescriptionRef: string;
}

const LONG_DESCRIPTION = `## Budget\n\n${'Description with accents: café, façade, naïve, résumé, jalapeño and über. '.repeat(600)}`;

export async function seedRestoreData(databaseUrl: string): Promise<RestoreSeed> {
  const connection = createConnection(databaseUrl, { max: 2 });
  const { db } = connection;
  try {
    const first = await createCoreFixture(db, 'Area of operations');
    const second = await createCoreFixture(db, 'Heart of the project');
    const folder = await createFolder(db, { workspaceId: first.workspaceId, spaceId: first.spaceId, name: 'Folder of actions' });
    const inFolder = await createList(db, { workspaceId: first.workspaceId, spaceId: first.spaceId, folderId: folder.id, name: 'List in folder', position: 'a1' });
    const inFirst = { workspaceId: first.workspaceId, actorId: first.actorId };
    const inSecond = { workspaceId: second.workspaceId, actorId: second.actorId };

    const budget = await createTaskViaCore(db, { ...inFirst, listId: first.listId, title: 'Review annual budget', descriptionMd: LONG_DESCRIPTION });
    await createTaskViaCore(db, { ...inFirst, listId: first.listId, title: 'Pay suppliers in March', statusId: first.statusIds.closed });
    await createTaskViaCore(db, { ...inFirst, listId: first.listId, title: 'Check invoices', parentTaskId: budget.id });
    const archived = await createTaskViaCore(db, { ...inFirst, listId: first.listId, title: 'Archived task of August' });
    const deleted = await createTaskViaCore(db, { ...inFirst, listId: first.listId, title: 'Task deleted' });
    await createTaskViaCore(db, { ...inFirst, listId: inFolder.list.id, title: 'Plan ahead data migration' });
    await createTaskViaCore(db, { ...inFirst, listId: inFolder.list.id, title: 'Done in the folder', statusId: inFolder.closed.id });
    const meeting = await createTaskViaCore(db, { ...inSecond, listId: second.listId, title: 'Organize quarterly meeting' });
    await createTaskViaCore(db, { ...inSecond, listId: second.listId, title: 'Book meeting room', parentTaskId: meeting.id });
    await archiveTask(db, archived.id);
    await deleteTask(db, deleted.id);

    const [member] = await db
      .select({ email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, first.workspaceId));
    if (member === undefined) throw new Error('The test workspace was left with no person.');
    const password = randomBytes(18).toString('base64url');
    await setPassword(db, member.email, password, new Date());
    return { tasks: 8, workspaceIds: [first.workspaceId, second.workspaceId], email: member.email, password, longDescriptionRef: budget.ref };
  } finally {
    await connection.close();
  }
}
