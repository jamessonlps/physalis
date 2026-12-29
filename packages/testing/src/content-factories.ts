import {
  attachments,
  checklistItems,
  checklists,
  comments,
  docs,
  favorites,
  fieldDefs,
  fieldLists,
  fieldOptions,
  fieldValues,
  files,
  importJobs,
  importNotes,
  itemTags,
  links,
  mutationPlans,
  notifications,
  reminders,
  tags,
  userIdentities,
  views,
  type Database,
} from '@physalis/db';
import { randomUUID } from 'node:crypto';
import { grantAgentSession } from './agent-fixtures.ts';
import { createUser } from './factories.ts';
import { insertItemRow } from './rows.ts';

type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];
type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

function onlyRow<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('The INSERT did not return the created row.');
  return row;
}

let counter = 0;

function nextNumber(): number {
  counter += 1;
  return counter;
}

type Workspaced<T> = Pick<T, Extract<keyof T, 'workspaceId'>>;

export type TagInput = Workspaced<Insert<typeof tags>> & Partial<Insert<typeof tags>>;

export async function createTag(db: Database, input: TagInput): Promise<Row<typeof tags>> {
  return onlyRow(
    await db
      .insert(tags)
      .values({ name: `Tag ${String(nextNumber())}`, color: 'gray', ...input })
      .returning(),
  );
}

export type TagItemInput = Pick<Insert<typeof itemTags>, 'workspaceId' | 'itemId' | 'tagId'> & Partial<Insert<typeof itemTags>>;

export async function tagItem(db: Database, input: TagItemInput): Promise<Row<typeof itemTags>> {
  return onlyRow(
    await db
      .insert(itemTags)
      .values({ position: 0, ...input })
      .returning(),
  );
}

export interface FieldOptionInput {
  readonly label?: string;
  readonly color?: Insert<typeof fieldOptions>['color'];
  readonly position?: string;
}

export interface CreateFieldInput {
  readonly workspaceId: string;
  readonly name?: string;
  readonly type?: Insert<typeof fieldDefs>['type'];
  readonly options?: readonly FieldOptionInput[];
  readonly listIds?: readonly string[];
}

export interface CreatedField {
  readonly field: Row<typeof fieldDefs>;
  readonly options: Row<typeof fieldOptions>[];
  readonly lists: Row<typeof fieldLists>[];
}

export async function createField(db: Database, input: CreateFieldInput): Promise<CreatedField> {
  return db.transaction(async (tx) => {
    const field = onlyRow(
      await tx
        .insert(fieldDefs)
        .values({
          workspaceId: input.workspaceId,
          name: input.name ?? `Field ${String(nextNumber())}`,
          type: input.type ?? 'text',
        })
        .returning(),
    );
    const options: Row<typeof fieldOptions>[] = [];
    for (const [index, option] of (input.options ?? []).entries()) {
      options.push(
        onlyRow(
          await tx
            .insert(fieldOptions)
            .values({
              workspaceId: input.workspaceId,
              fieldId: field.id,
              label: option.label ?? `Option ${String(index + 1)}`,
              color: option.color ?? 'gray',
              position: option.position ?? `a${String(index)}`,
            })
            .returning(),
        ),
      );
    }
    const activated: Row<typeof fieldLists>[] = [];
    for (const listId of input.listIds ?? []) {
      activated.push(onlyRow(await tx.insert(fieldLists).values({ workspaceId: input.workspaceId, fieldId: field.id, listId }).returning()));
    }
    return { field, options, lists: activated };
  });
}

export type FieldValueInput = Pick<Insert<typeof fieldValues>, 'workspaceId' | 'itemId' | 'fieldId' | 'fieldType'> &
  Partial<Insert<typeof fieldValues>>;

export async function setFieldValue(db: Database, input: FieldValueInput): Promise<Row<typeof fieldValues>> {
  const informed = [input.valueText, input.valueNumber, input.valueDate, input.optionId].some((value) => value !== undefined);
  let defaults: Partial<Insert<typeof fieldValues>> = {};
  if (!informed) {
    if (input.fieldType === 'dropdown') throw new Error('A dropdown value needs the optionId.');
    defaults =
      input.fieldType === 'text'
        ? { valueText: 'Value of test' }
        : input.fieldType === 'number'
          ? { valueNumber: '42' }
          : { valueDate: '2026-11-12' };
  }
  return onlyRow(await db.insert(fieldValues).values({ ...defaults, ...input }).returning());
}

export interface CreateChecklistInput {
  readonly workspaceId: string;
  readonly itemId: string;
  readonly title?: string;
  readonly items?: readonly { readonly text?: string; readonly done?: boolean; readonly position?: string }[];
}

export async function createChecklist(
  db: Database,
  input: CreateChecklistInput,
): Promise<{ checklist: Row<typeof checklists>; items: Row<typeof checklistItems>[] }> {
  return db.transaction(async (tx) => {
    const checklist = onlyRow(
      await tx
        .insert(checklists)
        .values({ workspaceId: input.workspaceId, itemId: input.itemId, title: input.title ?? 'Checklist of test' })
        .returning(),
    );
    const created: Row<typeof checklistItems>[] = [];
    for (const [index, item] of (input.items ?? []).entries()) {
      created.push(
        onlyRow(
          await tx
            .insert(checklistItems)
            .values({
              workspaceId: input.workspaceId,
              checklistId: checklist.id,
              text: item.text ?? `Step ${String(index + 1)}`,
              position: item.position ?? `a${String(index)}`,
              ...(item.done === undefined ? {} : { done: item.done }),
            })
            .returning(),
        ),
      );
    }
    return { checklist, items: created };
  });
}

export type CommentRowInput = Pick<Insert<typeof comments>, 'workspaceId' | 'itemId' | 'authorActorId'> &
  Partial<Insert<typeof comments>>;

export async function insertCommentRow(db: Database, input: CommentRowInput): Promise<Row<typeof comments>> {
  return onlyRow(await db.insert(comments).values({ bodyMd: 'Comment of test', ...input }).returning());
}

export type ReminderRowInput = Pick<Insert<typeof reminders>, 'workspaceId' | 'itemId' | 'authorActorId'> &
  Partial<Insert<typeof reminders>>;

export async function insertReminderRow(db: Database, input: ReminderRowInput): Promise<Row<typeof reminders>> {
  return onlyRow(
    await db
      .insert(reminders)
      .values({ triggerKind: 'before_due', daysBefore: 1, timeOfDay: '09:00', ...input })
      .returning(),
  );
}

export type NotificationRowInput = Pick<
  Insert<typeof notifications>,
  'workspaceId' | 'recipientActorId' | 'itemId' | 'reminderId'
> &
  Partial<Insert<typeof notifications>>;

export async function insertNotificationRow(db: Database, input: NotificationRowInput): Promise<Row<typeof notifications>> {
  const now = new Date();
  return onlyRow(await db.insert(notifications).values({ fireAt: now, sentAt: now, recovered: false, ...input }).returning());
}

export type FavoriteInput = Pick<Insert<typeof favorites>, 'workspaceId' | 'actorId'> & Partial<Insert<typeof favorites>>;

export async function createFavorite(db: Database, input: FavoriteInput): Promise<Row<typeof favorites>> {
  return onlyRow(await db.insert(favorites).values(input).returning());
}

export type ViewInput = Pick<Insert<typeof views>, 'workspaceId' | 'listId'> & Partial<Insert<typeof views>>;

export async function createView(db: Database, input: ViewInput): Promise<Row<typeof views>> {
  return onlyRow(
    await db
      .insert(views)
      .values({ kind: 'list', name: `View ${String(nextNumber())}`, options: {}, ...input })
      .returning(),
  );
}

export type LinkInput = Pick<Insert<typeof links>, 'workspaceId' | 'fromItemId' | 'toItemId'> & Partial<Insert<typeof links>>;

export async function createLink(db: Database, input: LinkInput): Promise<Row<typeof links>> {
  const category = input.category ?? 'manual';
  const provenance: Partial<Insert<typeof links>> =
    category === 'extracted'
      ? { transformVersion: 'v1', traceId: '0123456789abcdef0123456789abcdef', sourceRevision: 1 }
      : category === 'inferred'
        ? { model: 'test-model', confidence: 0.8, transformVersion: 'v1', traceId: '0123456789abcdef0123456789abcdef' }
        : {};
  return onlyRow(await db.insert(links).values({ kind: 'related', ...provenance, ...input, category }).returning());
}

export type MutationPlanInput = Pick<Insert<typeof mutationPlans>, 'workspaceId' | 'agentActorId'> &
  Partial<Insert<typeof mutationPlans>> & {
    personActorId?: string;
  };

export async function createMutationPlan(
  db: Database,
  input: MutationPlanInput,
): Promise<{ plan: Row<typeof mutationPlans>; sessionId: string }> {
  const { personActorId, ...columns } = input;
  let sessionId = columns.sessionId;
  if (sessionId === undefined) {
    if (personActorId === undefined) throw new Error('Without sessionId, give the person who opens the session (personActorId).');
    sessionId = (
      await grantAgentSession(db, {
        ctx: { workspaceId: input.workspaceId, actorId: personActorId },
        agentActorId: input.agentActorId,
      })
    ).sessionId;
  }
  const createdAt = columns.createdAt ?? new Date();
  const plan = onlyRow(
    await db
      .insert(mutationPlans)
      .values({
        kind: 'archive',
        title: 'Archive tasks of test',
        operations: [{ type: 'archive_task', taskId: randomUUID(), expectedRevision: 1 }],
        labels: {},
        hash: randomUUID().replaceAll('-', '').repeat(2),
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 10 * 60_000),
        ...columns,
        sessionId,
      })
      .returning(),
  );
  return { plan, sessionId };
}

export type DocRowInput = Pick<Insert<typeof docs>, 'workspaceId'> &
  Partial<Omit<Insert<typeof docs>, 'itemId'>> & {
    authorActorId: string;
    title?: string;
    ref?: string;
  };

export async function insertDocRow(
  db: Database,
  input: DocRowInput,
): Promise<{ item: Awaited<ReturnType<typeof insertItemRow>>; doc: Row<typeof docs> }> {
  const { authorActorId, title, ref, ...docFields } = input;
  return db.transaction(async (tx) => {
    const item = await insertItemRow(tx, {
      workspaceId: input.workspaceId,
      authorActorId,
      type: 'doc',
      title: title ?? 'Doc of test',
      ...(ref === undefined ? {} : { ref }),
    });
    const doc = onlyRow(await tx.insert(docs).values({ position: 'a0', ...docFields, itemId: item.id }).returning());
    return { item, doc };
  });
}

export type FileRowInput = Pick<Insert<typeof files>, 'workspaceId'> &
  Partial<Omit<Insert<typeof files>, 'itemId'>> & {
    authorActorId: string;
    title?: string;
    ref?: string;
  };

export async function insertFileRow(
  db: Database,
  input: FileRowInput,
): Promise<{ item: Awaited<ReturnType<typeof insertItemRow>>; file: Row<typeof files> }> {
  const { authorActorId, title, ref, ...fileFields } = input;
  return db.transaction(async (tx) => {
    const item = await insertItemRow(tx, {
      workspaceId: input.workspaceId,
      authorActorId,
      type: 'file',
      title: title ?? 'file-of-test.pdf',
      ...(ref === undefined ? {} : { ref }),
    });
    const file = onlyRow(
      await tx
        .insert(files)
        .values({
          storageKey: `${input.workspaceId}/${randomUUID()}`,
          mimeType: 'application/pdf',
          ...fileFields,
          itemId: item.id,
        })
        .returning(),
    );
    return { item, file };
  });
}

export type AttachmentInput = Pick<Insert<typeof attachments>, 'workspaceId' | 'ownerItemId' | 'fileItemId' | 'authorActorId'> &
  Partial<Insert<typeof attachments>>;

export async function createAttachment(db: Database, input: AttachmentInput): Promise<Row<typeof attachments>> {
  return onlyRow(await db.insert(attachments).values({ ownerItemType: 'task', ...input }).returning());
}

export type ImportJobInput = Pick<Insert<typeof importJobs>, 'workspaceId' | 'sessionId' | 'agentActorId'> &
  Partial<Insert<typeof importJobs>>;

export async function createImportJob(db: Database, input: ImportJobInput): Promise<Row<typeof importJobs>> {
  return onlyRow(await db.insert(importJobs).values({ vault: 'vault-of-test', total: 1, ...input }).returning());
}

export type ImportNoteInput = Pick<Insert<typeof importNotes>, 'workspaceId' | 'importJobId'> & Partial<Insert<typeof importNotes>>;

export async function createImportNote(db: Database, input: ImportNoteInput): Promise<Row<typeof importNotes>> {
  const number = nextNumber();
  return onlyRow(
    await db
      .insert(importNotes)
      .values({
        vaultPath: `notes/note-${String(number)}.md`,
        title: `Note ${String(number)}`,
        kind: 'doc',
        status: 'failed',
        errorCode: 'parse_error',
        ...input,
      })
      .returning(),
  );
}

export type UserIdentityInput = Partial<Insert<typeof userIdentities>>;

export async function createUserIdentity(db: Database, input: UserIdentityInput = {}): Promise<Row<typeof userIdentities>> {
  const userId = input.userId ?? (await createUser(db)).id;
  return onlyRow(
    await db
      .insert(userIdentities)
      .values({ provider: 'google', subject: `google-${randomUUID()}`, ...input, userId })
      .returning(),
  );
}
