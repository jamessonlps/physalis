import {
  items,
  tasks,
  type Database,
} from '@physalis/db';

type Item = typeof items.$inferSelect;
type Task = typeof tasks.$inferSelect;
type NewItem = typeof items.$inferInsert;
type NewTask = typeof tasks.$inferInsert;

let refCounter = 0;

function nextRef(): string {
  refCounter += 1;
  return `TEST-${String(refCounter)}`;
}

function onlyRow<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('The INSERT did not return the created row.');
  return row;
}

export type ItemRowInput = Pick<NewItem, 'workspaceId' | 'authorActorId'> & Partial<NewItem>;

export async function insertItemRow(db: Pick<Database, 'insert'>, input: ItemRowInput): Promise<Item> {
  return onlyRow(
    await db
      .insert(items)
      .values({ type: 'task', title: 'Item of test', ref: nextRef(), ...input })
      .returning(),
  );
}

export type TaskRowInput = Pick<NewTask, 'workspaceId' | 'listId' | 'statusId'> &
  Partial<Omit<NewTask, 'itemId'>> & {
    authorActorId: string;
    title?: string;
    ref?: string;
  };

export async function insertTaskRow(db: Database, input: TaskRowInput): Promise<{ item: Item; task: Task }> {
  const { authorActorId, title, ref, ...taskFields } = input;
  return db.transaction(async (tx) => {
    const item = await insertItemRow(tx, {
      workspaceId: input.workspaceId,
      authorActorId,
      ...(title === undefined ? {} : { title }),
      ...(ref === undefined ? {} : { ref }),
    });
    const task = onlyRow(
      await tx
        .insert(tasks)
        .values({ position: 'a0', ...taskFields, itemId: item.id })
        .returning(),
    );
    return { item, task };
  });
}
