import {
  createChecklist,
  createContentScope,
  createFavorite,
  createField,
  createLink,
  createTag,
  createView,
  expectPostgresRefusal,
  insertCommentRow,
  insertNotificationRow,
  insertReminderRow,
  insertTaskRow,
  openTestDb,
  PG_ERROR,
  setFieldValue,
  tagItem,
  type ContentScope,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CATEGORY_COLORS,
  checklistItems,
  checklists,
  fieldDefs,
  fieldLists,
  fieldOptions,
  fieldValues,
  itemTags,
  items,
  links,
  notifications,
  reminders,
  tags,
  tasks,
} from './schema/index.ts';

let testDb: TestDb;
let a: ContentScope;
let b: ContentScope;

beforeAll(async () => {
  testDb = await openTestDb();
  a = await createContentScope(testDb.db);
  b = await createContentScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const check = PG_ERROR.checkViolation;
const unique = PG_ERROR.uniqueViolation;

async function newTask(scope: ContentScope, overrides: Partial<Parameters<typeof insertTaskRow>[1]> = {}) {
  return insertTaskRow(db(), {
    workspaceId: scope.workspaceId,
    authorActorId: scope.actorId,
    listId: scope.listId,
    statusId: scope.statusId,
    ...overrides,
  });
}

describe('[db:unique-tag-name] tags', () => {
  it('[db:unique-tag-name] the same name in a different letter case is refused; with a different accent, or in another workspace, it gets in', async () => {
    await createTag(db(), { workspaceId: a.workspaceId, name: 'Urgent' });

    await expectPostgresRefusal(createTag(db(), { workspaceId: a.workspaceId, name: 'URGENT' }), {
      code: unique,
      constraint: 'tags_name_unique_idx',
    });
    await expectPostgresRefusal(createTag(db(), { workspaceId: a.workspaceId, name: 'urgent' }), {
      code: unique,
      constraint: 'tags_name_unique_idx',
    });

    await expect(createTag(db(), { workspaceId: a.workspaceId, name: 'Urgénte' })).resolves.toMatchObject({ name: 'Urgénte' });
    await expect(createTag(db(), { workspaceId: b.workspaceId, name: 'Urgent' })).resolves.toMatchObject({ name: 'Urgent' });
  });

  it('the name must be 1 to 40 characters, with no spaces at the ends', async () => {
    await expect(createTag(db(), { workspaceId: a.workspaceId, name: 'x'.repeat(40) })).resolves.toBeDefined();
    for (const name of ['', ' empty', 'empty ', 'x'.repeat(41)]) {
      await expectPostgresRefusal(createTag(db(), { workspaceId: a.workspaceId, name }), { code: check, constraint: 'tags_name_check' });
    }
  });
});

describe('[db:categorical-color] colors', () => {
  it('[db:categorical-color] the ten colors get in, and one outside them is refused in tags and in field_options', async () => {
    for (const color of CATEGORY_COLORS) {
      await createTag(db(), { workspaceId: a.workspaceId, color });
    }
    expect(CATEGORY_COLORS).toHaveLength(10);

    await expectPostgresRefusal(
      testDb.pool.query(`INSERT INTO tags (workspace_id, name, color) VALUES ($1, 'Magenta', 'magenta')`, [a.workspaceId]),
      { code: PG_ERROR.invalidTextRepresentation },
    );
    await expectPostgresRefusal(
      testDb.pool.query(
        `INSERT INTO field_options (workspace_id, field_id, label, color, position) VALUES ($1, $2, 'Magenta', '#ff00ff', 'a5')`,
        [a.workspaceId, a.dropdownFieldId],
      ),
      { code: PG_ERROR.invalidTextRepresentation },
    );
  });
});

describe('[db:deleted-tag-leaves-tasks] applied tags', () => {
  it('[db:deleted-tag-leaves-tasks] deleting the tag deletes its rows in item_tags and only its own', async () => {
    const doomed = await createTag(db(), { workspaceId: a.workspaceId });
    const kept = await createTag(db(), { workspaceId: a.workspaceId });
    const first = await newTask(a);
    const second = await newTask(a);
    await tagItem(db(), { workspaceId: a.workspaceId, itemId: first.item.id, tagId: doomed.id });
    await tagItem(db(), { workspaceId: a.workspaceId, itemId: second.item.id, tagId: doomed.id, position: 1 });
    await tagItem(db(), { workspaceId: a.workspaceId, itemId: first.item.id, tagId: kept.id, position: 1 });

    await db().delete(tags).where(eq(tags.id, doomed.id));

    const left = await db().select().from(itemTags).where(eq(itemTags.itemId, first.item.id));
    expect(left.map((row) => row.tagId)).toEqual([kept.id]);
    expect(await db().select().from(itemTags).where(eq(itemTags.itemId, second.item.id))).toEqual([]);
    expect(await db().select({ id: items.id }).from(items).where(eq(items.id, first.item.id))).toHaveLength(1);
  });

  it('the same tag on the same item, or a negative position, is refused', async () => {
    const tag = await createTag(db(), { workspaceId: a.workspaceId });
    const { item } = await newTask(a);
    await tagItem(db(), { workspaceId: a.workspaceId, itemId: item.id, tagId: tag.id });
    await expectPostgresRefusal(tagItem(db(), { workspaceId: a.workspaceId, itemId: item.id, tagId: tag.id }), {
      code: unique,
      constraint: 'item_tags_pkey',
    });
    const other = await createTag(db(), { workspaceId: a.workspaceId });
    await expectPostgresRefusal(tagItem(db(), { workspaceId: a.workspaceId, itemId: item.id, tagId: other.id, position: -1 }), {
      code: check,
      constraint: 'item_tags_position_check',
    });
  });
});

describe('custom fields', () => {
  it('[db:immutable-field-type] changing the type of a field is refused; changing its name, or rewriting the same type, is not', async () => {
    const { field } = await createField(db(), { workspaceId: a.workspaceId, type: 'text' });

    await expectPostgresRefusal(db().update(fieldDefs).set({ type: 'number' }).where(eq(fieldDefs.id, field.id)), {
      code: PG_ERROR.restrictViolation,
    });
    const [still] = await db().select().from(fieldDefs).where(eq(fieldDefs.id, field.id));
    expect(still?.type).toBe('text');

    await db().update(fieldDefs).set({ name: 'Renamed' }).where(eq(fieldDefs.id, field.id));
    await db().update(fieldDefs).set({ type: 'text' }).where(eq(fieldDefs.id, field.id));
    const [renamed] = await db().select().from(fieldDefs).where(eq(fieldDefs.id, field.id));
    expect(renamed).toMatchObject({ name: 'Renamed', type: 'text' });
  });

  it('the field name is unique per workspace regardless of letter case, and has up to 60 characters', async () => {
    await createField(db(), { workspaceId: a.workspaceId, name: 'Budget' });
    await expectPostgresRefusal(createField(db(), { workspaceId: a.workspaceId, name: 'BUDGET' }), {
      code: unique,
      constraint: 'field_defs_name_unique_idx',
    });
    await expect(createField(db(), { workspaceId: b.workspaceId, name: 'Budget' })).resolves.toBeDefined();
    await expectPostgresRefusal(createField(db(), { workspaceId: a.workspaceId, name: 'x'.repeat(61) }), {
      code: check,
      constraint: 'field_defs_name_check',
    });
  });

  it('[db:field-values-type] a value in the wrong column, in two columns or in none is refused; in the column of its type it gets in', async () => {
    const { field } = await createField(db(), { workspaceId: a.workspaceId, type: 'text' });
    const number = await createField(db(), { workspaceId: a.workspaceId, type: 'number' });
    const date = await createField(db(), { workspaceId: a.workspaceId, type: 'date' });
    const { item } = await newTask(a);
    const base = { workspaceId: a.workspaceId, itemId: item.id };
    const refused = (operation: PromiseLike<unknown>) => expectPostgresRefusal(operation, { code: check, constraint: 'field_values_value_check' });

    await refused(setFieldValue(db(), { ...base, fieldId: field.id, fieldType: 'text', valueNumber: '5' }));
    await refused(setFieldValue(db(), { ...base, fieldId: number.field.id, fieldType: 'number', valueText: 'five' }));
    await refused(setFieldValue(db(), { ...base, fieldId: date.field.id, fieldType: 'date', valueText: '2026-11-12' }));
    await refused(setFieldValue(db(), { ...base, fieldId: field.id, fieldType: 'text', optionId: a.optionId }));
    await refused(setFieldValue(db(), { ...base, fieldId: field.id, fieldType: 'text', valueText: 'a', valueNumber: '1' }));
    await refused(db().insert(fieldValues).values({ ...base, fieldId: field.id, fieldType: 'text' }));
    await refused(db().insert(fieldValues).values({ ...base, fieldId: a.dropdownFieldId, fieldType: 'dropdown' }));

    await expect(setFieldValue(db(), { ...base, fieldId: field.id, fieldType: 'text' })).resolves.toMatchObject({ valueText: 'Value of test' });
    await expect(setFieldValue(db(), { ...base, fieldId: number.field.id, fieldType: 'number' })).resolves.toMatchObject({ valueNumber: '42' });
    await expect(setFieldValue(db(), { ...base, fieldId: date.field.id, fieldType: 'date' })).resolves.toMatchObject({ valueDate: '2026-11-12' });
    await expect(
      setFieldValue(db(), { ...base, fieldId: a.dropdownFieldId, fieldType: 'dropdown', optionId: a.optionId }),
    ).resolves.toMatchObject({ optionId: a.optionId });
  });

  it('[db:field-values-type] the number stays between -1e15 and 1e15 and NaN and infinity are refused; the text has up to 1000 characters', async () => {
    const number = await createField(db(), { workspaceId: a.workspaceId, type: 'number' });
    const text = await createField(db(), { workspaceId: a.workspaceId, type: 'text' });
    const insertNumber = async (itemId: string, value: string) =>
      testDb.pool.query(
        `INSERT INTO field_values (workspace_id, item_id, field_id, field_type, value_number) VALUES ($1, $2, $3, 'number', $4::numeric)`,
        [a.workspaceId, itemId, number.field.id, value],
      );

    const edge = await newTask(a);
    await insertNumber(edge.item.id, '1000000000000000');
    const low = await newTask(a);
    await insertNumber(low.item.id, '-1000000000000000');
    for (const value of ['1000000000000001', '-1000000000000001', 'NaN', 'Infinity', '-Infinity']) {
      const { item } = await newTask(a);
      await expectPostgresRefusal(insertNumber(item.id, value), { code: check, constraint: 'field_values_number_check' });
    }

    const { item } = await newTask(a);
    await expectPostgresRefusal(
      setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: text.field.id, fieldType: 'text', valueText: 'x'.repeat(1001) }),
      { code: check, constraint: 'field_values_text_check' },
    );
    await expect(
      setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: text.field.id, fieldType: 'text', valueText: 'x'.repeat(1000) }),
    ).resolves.toBeDefined();
  });

  it('[db:field-values-option] an option from another field is refused; deleting the option deletes the value', async () => {
    const first = await createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{}, {}] });
    const second = await createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{}] });
    const [kept, doomed] = first.options;
    const foreignOption = second.options[0];
    if (kept === undefined || doomed === undefined || foreignOption === undefined) throw new Error('Options expected.');
    const { item } = await newTask(a);
    const other = await newTask(a);

    await expectPostgresRefusal(
      setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: first.field.id, fieldType: 'dropdown', optionId: foreignOption.id }),
      { code: PG_ERROR.foreignKeyViolation, constraint: 'field_values_option_fk' },
    );

    await setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: first.field.id, fieldType: 'dropdown', optionId: doomed.id });
    await setFieldValue(db(), { workspaceId: a.workspaceId, itemId: other.item.id, fieldId: first.field.id, fieldType: 'dropdown', optionId: kept.id });

    await db().delete(fieldOptions).where(eq(fieldOptions.id, doomed.id));

    const left = await db().select().from(fieldValues).where(eq(fieldValues.fieldId, first.field.id));
    expect(left.map((row) => row.optionId)).toEqual([kept.id]);
  });

  it('[db:deleted-field-clears-all] deleting the field deletes its options, activations and values, and only its own', async () => {
    const doomed = await createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{}, {}], listIds: [a.listId] });
    const kept = await createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{}], listIds: [a.listId] });
    const [option] = doomed.options;
    const [keptOption] = kept.options;
    if (option === undefined || keptOption === undefined) throw new Error('Options expected.');
    const { item } = await newTask(a);
    await setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: doomed.field.id, fieldType: 'dropdown', optionId: option.id });
    await setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: kept.field.id, fieldType: 'dropdown', optionId: keptOption.id });

    await db().delete(fieldDefs).where(eq(fieldDefs.id, doomed.field.id));

    expect(await db().select().from(fieldOptions).where(eq(fieldOptions.fieldId, doomed.field.id))).toEqual([]);
    expect(await db().select().from(fieldLists).where(eq(fieldLists.fieldId, doomed.field.id))).toEqual([]);
    expect(await db().select().from(fieldValues).where(eq(fieldValues.fieldId, doomed.field.id))).toEqual([]);
    expect(await db().select().from(fieldOptions).where(eq(fieldOptions.fieldId, kept.field.id))).toHaveLength(1);
    expect(await db().select().from(fieldLists).where(eq(fieldLists.fieldId, kept.field.id))).toHaveLength(1);
    expect(await db().select().from(fieldValues).where(eq(fieldValues.fieldId, kept.field.id))).toHaveLength(1);
    expect(await db().select({ id: items.id }).from(items).where(eq(items.id, item.id))).toHaveLength(1);
  });

  it('the value of a field that is inactive in the list stays stored: nothing links the value to the list', async () => {
    const { field } = await createField(db(), { workspaceId: a.workspaceId, type: 'text', listIds: [a.listId] });
    const { item } = await newTask(a);
    await setFieldValue(db(), { workspaceId: a.workspaceId, itemId: item.id, fieldId: field.id, fieldType: 'text', valueText: 'saved' });

    await db().delete(fieldLists).where(eq(fieldLists.fieldId, field.id));

    const [value] = await db().select().from(fieldValues).where(eq(fieldValues.itemId, item.id));
    expect(value?.valueText).toBe('saved');
  });

  it('[db:option-only-on-dropdown] an option on a field that is not a dropdown is refused', async () => {
    for (const type of ['text', 'number', 'date'] as const) {
      const { field } = await createField(db(), { workspaceId: a.workspaceId, type });
      await expectPostgresRefusal(createField(db(), { workspaceId: a.workspaceId, type, options: [{}] }), {
        code: PG_ERROR.foreignKeyViolation,
        constraint: 'field_options_field_fk',
      });
      await expectPostgresRefusal(
        db().insert(fieldOptions).values({
          workspaceId: a.workspaceId,
          fieldId: field.id,
          fieldType: type,
          label: 'Option',
          color: 'gray',
          position: 'a0',
        }),
        { code: check, constraint: 'field_options_field_type_check' },
      );
    }
    await expect(createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{ label: 'Ok' }] })).resolves.toBeDefined();
  });

  it('the option label has up to 40 characters and the position is not empty', async () => {
    await expectPostgresRefusal(
      createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{ label: 'x'.repeat(41) }] }),
      { code: check, constraint: 'field_options_label_check' },
    );
    await expectPostgresRefusal(
      createField(db(), { workspaceId: a.workspaceId, type: 'dropdown', options: [{ position: '' }] }),
      { code: check, constraint: 'field_options_position_check' },
    );
  });

  it('[db:position-by-content-bytes] the positions of options and checklist items are ordered by bytes, not by the database\'s collation', async () => {
    const positions = ['b', 'a', 'Z', 'B'];
    const field = await createField(db(), {
      workspaceId: a.workspaceId,
      type: 'dropdown',
      options: positions.map((position) => ({ position })),
    });
    const { checklist } = await createChecklist(db(), {
      workspaceId: a.workspaceId,
      itemId: a.taskId,
      items: positions.map((position) => ({ position })),
    });

    const options = await testDb.pool.query<{ position: string }>(
      `SELECT position FROM field_options WHERE field_id = $1 ORDER BY position`,
      [field.field.id],
    );
    const listItems = await testDb.pool.query<{ position: string }>(
      `SELECT position FROM checklist_items WHERE checklist_id = $1 ORDER BY position`,
      [checklist.id],
    );
    expect(options.rows.map((row) => row.position)).toEqual(['B', 'Z', 'a', 'b']);
    expect(listItems.rows.map((row) => row.position)).toEqual(['B', 'Z', 'a', 'b']);
    const collations = await testDb.pool.query<{ table_name: string; collation_name: string }>(
      `SELECT table_name, collation_name FROM information_schema.columns
       WHERE column_name = 'position' AND table_name IN ('field_options', 'checklist_items') ORDER BY table_name`,
    );
    expect(collations.rows).toEqual([
      { table_name: 'checklist_items', collation_name: 'C' },
      { table_name: 'field_options', collation_name: 'C' },
    ]);
  });
});

describe('checklists', () => {
  it('[db:checklist-only-on-task] a checklist on an item that is not a task is refused', async () => {
    await expectPostgresRefusal(createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.docId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'checklists_item_fk',
    });
    await expectPostgresRefusal(
      db().insert(checklists).values({ workspaceId: a.workspaceId, itemId: a.docId, itemType: 'doc', title: 'Steps' }),
      { code: check, constraint: 'checklists_item_type_check' },
    );
    await expect(createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId })).resolves.toBeDefined();
  });

  it('[db:checklist-items-cascade] deleting the checklist deletes its items, and only its own', async () => {
    const doomed = await createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, items: [{}, {}] });
    const kept = await createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, items: [{ done: true }] });

    await db().delete(checklists).where(eq(checklists.id, doomed.checklist.id));

    expect(await db().select().from(checklistItems).where(eq(checklistItems.checklistId, doomed.checklist.id))).toEqual([]);
    expect(await db().select().from(checklistItems).where(eq(checklistItems.checklistId, kept.checklist.id))).toMatchObject([{ done: true }]);
  });

  it('the item\'s title and text have limits, and the item starts unchecked', async () => {
    await expectPostgresRefusal(createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, title: 'x'.repeat(201) }), {
      code: check,
      constraint: 'checklists_title_check',
    });
    await expectPostgresRefusal(createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, items: [{ text: 'x'.repeat(501) }] }), {
      code: check,
      constraint: 'checklist_items_text_check',
    });
    await expectPostgresRefusal(createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, items: [{ position: '' }] }), {
      code: check,
      constraint: 'checklist_items_position_check',
    });
    const created = await createChecklist(db(), { workspaceId: a.workspaceId, itemId: a.taskId, items: [{}] });
    expect(created.items[0]?.done).toBe(false);
  });
});

describe('comments', () => {
  it('[db:comment-text] empty text, text with only spaces or text above the limit is refused, and so is an edit made before the creation', async () => {
    const base = { workspaceId: a.workspaceId, itemId: a.taskId, authorActorId: a.actorId };
    const refused = (overrides: Partial<Parameters<typeof insertCommentRow>[1]>, constraint: string) =>
      expectPostgresRefusal(insertCommentRow(db(), { ...base, ...overrides }), { code: check, constraint });

    await refused({ bodyMd: '' }, 'comments_body_check');
    await refused({ bodyMd: '   \n\t ' }, 'comments_body_check');
    await refused({ bodyMd: 'x'.repeat(50001) }, 'comments_body_check');
    const created = new Date('2026-11-12T10:00:00Z');
    await refused({ createdAt: created, editedAt: new Date('2026-11-12T09:59:59Z') }, 'comments_edited_check');
    await refused({ createdAt: created, deletedAt: new Date('2026-11-12T09:59:59Z') }, 'comments_deleted_check');

    await expect(insertCommentRow(db(), { ...base, bodyMd: 'x'.repeat(50000) })).resolves.toBeDefined();
    await expect(insertCommentRow(db(), { ...base, bodyMd: ' text with space at the ends ' })).resolves.toBeDefined();
    await expect(
      insertCommentRow(db(), { ...base, createdAt: created, editedAt: created, deletedAt: new Date('2026-11-12T10:05:00Z') }),
    ).resolves.toBeDefined();
  });
});

describe('favorites', () => {
  it('[db:unique-favorite] the same target twice for the same actor is refused, and so is a favorite with no target or with two', async () => {
    const scope = await createContentScope(db());
    const base = { workspaceId: scope.workspaceId, actorId: scope.actorId };
    await createFavorite(db(), { ...base, listId: scope.listId });
    await createFavorite(db(), { ...base, itemId: scope.taskId });

    await expectPostgresRefusal(createFavorite(db(), { ...base, listId: scope.listId }), {
      code: unique,
      constraint: 'favorites_list_unique_idx',
    });
    await expectPostgresRefusal(createFavorite(db(), { ...base, itemId: scope.taskId }), {
      code: unique,
      constraint: 'favorites_item_unique_idx',
    });
    await expectPostgresRefusal(createFavorite(db(), base), { code: check, constraint: 'favorites_target_check' });
    await expectPostgresRefusal(createFavorite(db(), { ...base, listId: scope.listId, itemId: scope.taskId }), {
      code: check,
      constraint: 'favorites_target_check',
    });

    await expect(createFavorite(db(), { workspaceId: scope.workspaceId, actorId: scope.agentId, listId: scope.listId })).resolves.toBeDefined();
  });
});

describe('views', () => {
  it('[db:unique-source-view] a second source view of the same type in the list is refused, and so are options that are not an object', async () => {
    const scope = await createContentScope(db());
    const base = { workspaceId: scope.workspaceId, listId: scope.listId };
    await createView(db(), { ...base, kind: 'list', builtIn: true });

    await expectPostgresRefusal(createView(db(), { ...base, kind: 'list', builtIn: true }), {
      code: unique,
      constraint: 'views_built_in_unique_idx',
    });
    await expectPostgresRefusal(createView(db(), { ...base, options: [] }), { code: check, constraint: 'views_options_check' });
    await expectPostgresRefusal(createView(db(), { ...base, options: 'text' }), { code: check, constraint: 'views_options_check' });
    await expectPostgresRefusal(createView(db(), { ...base, revision: 0 }), { code: check, constraint: 'views_revision_check' });
    await expectPostgresRefusal(createView(db(), { ...base, name: '' }), { code: check, constraint: 'views_name_check' });

    await expect(createView(db(), { ...base, kind: 'board', builtIn: true })).resolves.toBeDefined();
    await expect(createView(db(), { ...base, kind: 'list' })).resolves.toMatchObject({ revision: 1, builtIn: false });
    await expect(createView(db(), { ...base, kind: 'list' })).resolves.toBeDefined();
    await expect(createView(db(), { workspaceId: a.workspaceId, listId: a.listId, builtIn: true })).resolves.toBeDefined();
  });
});

describe('reminders and notifications', () => {
  const base = () => ({ workspaceId: a.workspaceId, itemId: a.taskId, authorActorId: a.actorId });
  const trigger = { code: check, constraint: 'reminders_trigger_check' };
  const state = { code: check, constraint: 'reminders_state_check' };
  const at = new Date('2026-12-01T12:00:00Z');

  it('[db:reminder-trigger] trigger columns that do not match the type are refused', async () => {
    await expectPostgresRefusal(
      db().insert(reminders).values({ ...base(), triggerKind: 'before_due', timeOfDay: '09:00' }),
      trigger,
    );
    await expectPostgresRefusal(db().insert(reminders).values({ ...base(), triggerKind: 'before_due', daysBefore: 1 }), trigger);
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), at }), trigger);
    await expectPostgresRefusal(db().insert(reminders).values({ ...base(), triggerKind: 'at' }), trigger);
    await expectPostgresRefusal(db().insert(reminders).values({ ...base(), triggerKind: 'at', at, daysBefore: 1 }), trigger);
    await expectPostgresRefusal(db().insert(reminders).values({ ...base(), triggerKind: 'at', at, timeOfDay: '09:00' }), trigger);
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), daysBefore: 366 }), {
      code: check,
      constraint: 'reminders_days_before_check',
    });
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), daysBefore: -1 }), {
      code: check,
      constraint: 'reminders_days_before_check',
    });

    await expect(insertReminderRow(db(), { ...base(), daysBefore: 0 })).resolves.toMatchObject({ timeOfDay: '09:00:00', state: 'scheduled', attempts: 0 });
    await expect(insertReminderRow(db(), { ...base(), daysBefore: 365 })).resolves.toBeDefined();
    await expect(
      db().insert(reminders).values({ ...base(), triggerKind: 'at', at }).returning(),
    ).resolves.toMatchObject([{ at }]);
  });

  it('[db:reminder-state] an inconsistent state with sent_at, fired_for or error_code is refused', async () => {
    const sentAt = new Date('2026-12-01T09:00:00Z');
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), sentAt }), state);
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), errorCode: 'upload_failure' }), state);
    for (const status of ['sent', 'recovered'] as const) {
      await expectPostgresRefusal(insertReminderRow(db(), { ...base(), state: status, firedFor: sentAt }), state);
      await expectPostgresRefusal(insertReminderRow(db(), { ...base(), state: status, sentAt }), state);
      await expectPostgresRefusal(insertReminderRow(db(), { ...base(), state: status, sentAt, firedFor: sentAt, errorCode: 'upload_failure' }), state);
      await expect(insertReminderRow(db(), { ...base(), state: status, sentAt, firedFor: sentAt })).resolves.toBeDefined();
    }
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), state: 'failed' }), state);
    await expect(insertReminderRow(db(), { ...base(), state: 'failed', errorCode: 'upload_failure', attempts: 3 })).resolves.toBeDefined();
    for (const errorCode of ['Upload failure', 'connect ECONNREFUSED 127.0.0.1:5432', '1failure', '']) {
      await expectPostgresRefusal(insertReminderRow(db(), { ...base(), state: 'failed', errorCode }), {
        code: check,
        constraint: 'reminders_error_code_check',
      });
    }
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), attempts: -1 }), { code: check, constraint: 'reminders_attempts_check' });
  });

  it('the reminder only exists on a task', async () => {
    await expectPostgresRefusal(insertReminderRow(db(), { ...base(), itemId: a.docId }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'reminders_item_fk',
    });
  });

  it('[db:unique-notification] the same reminder with the same fire_at is refused; with a different fire_at, it gets in', async () => {
    const reminder = await insertReminderRow(db(), base());
    const fireAt = new Date('2026-12-01T09:00:00Z');
    const notify = (overrides: Partial<Parameters<typeof insertNotificationRow>[1]>) =>
      insertNotificationRow(db(), {
        workspaceId: a.workspaceId,
        recipientActorId: a.actorId,
        itemId: a.taskId,
        reminderId: reminder.id,
        ...overrides,
      });
    await notify({ fireAt });

    await expectPostgresRefusal(notify({ fireAt }), { code: unique, constraint: 'notifications_reminder_fire_unique' });

    await expect(notify({ fireAt: new Date('2026-12-02T09:00:00Z') })).resolves.toBeDefined();
    const other = await insertReminderRow(db(), base());
    await expect(notify({ fireAt, reminderId: other.id })).resolves.toMatchObject({ readAt: null, recovered: false });
    expect(await db().select().from(notifications).where(eq(notifications.reminderId, reminder.id))).toHaveLength(2);
  });
});

describe('recurrence', () => {
  it('[db:recurrence-one-occurrence] the same occurrence on two tasks is refused, and so is a task as an occurrence of itself', async () => {
    const occurrence = await newTask(a);
    const first = await newTask(a, { recurrenceSpawnedTaskId: occurrence.item.id });
    expect(first.task.recurrenceSpawnedTaskId).toBe(occurrence.item.id);

    await expectPostgresRefusal(newTask(a, { recurrenceSpawnedTaskId: occurrence.item.id }), {
      code: unique,
      constraint: 'tasks_recurrence_spawned_unique_idx',
    });

    const lonely = await newTask(a);
    await expectPostgresRefusal(
      db().update(tasks).set({ recurrenceSpawnedTaskId: lonely.item.id }).where(eq(tasks.itemId, lonely.item.id)),
      { code: check, constraint: 'tasks_recurrence_spawned_check' },
    );

    await expect(newTask(a)).resolves.toBeDefined();
    await expect(newTask(a)).resolves.toBeDefined();
  });

  it('[db:recurrence-jsonb] recurrence_rule no longer exists, and a recurrence that is not an object is refused', async () => {
    const column = await testDb.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'tasks' AND column_name IN ('recurrence_rule', 'recurrence')`,
    );
    expect(column.rows.map((row) => row.column_name)).toEqual(['recurrence']);

    for (const recurrence of [[], ['FREQ=WEEKLY'], 'FREQ=WEEKLY', 7, true]) {
      await expectPostgresRefusal(newTask(a, { recurrence }), { code: check, constraint: 'tasks_recurrence_check' });
    }
    await expectPostgresRefusal(testDb.pool.query(`UPDATE tasks SET recurrence = 'null'::jsonb WHERE item_id = $1`, [a.taskId]), {
      code: check,
      constraint: 'tasks_recurrence_check',
    });
    const rule = { rule: 'FREQ=MONTHLY', from: 'due', anchorDay: 31 };
    const { task } = await newTask(a, { recurrence: rule });
    expect(task.recurrence).toEqual(rule);
    const { task: plain } = await newTask(a);
    expect(plain.recurrence).toBeNull();
  });
});

describe('links', () => {
  async function fresh() {
    const first = await newTask(a);
    const second = await newTask(a);
    return { workspaceId: a.workspaceId, authorActorId: a.actorId, first: first.item.id, second: second.item.id };
  }
  const pairIdx = { code: unique, constraint: 'links_manual_pair_unique_idx' };
  const provenance = { code: check, constraint: 'links_provenance_check' };
  const trace = '0123456789abcdef0123456789abcdef';

  it('[db:unique-link-pair] a related link in the opposite direction, a blocks link in both directions, and a task linked to itself are refused', async () => {
    const s = await fresh();
    const link = (kind: 'blocks' | 'related', from: string, to: string) =>
      createLink(db(), { workspaceId: s.workspaceId, authorActorId: s.authorActorId, kind, fromItemId: from, toItemId: to });

    await link('related', s.first, s.second);
    await expectPostgresRefusal(link('related', s.second, s.first), pairIdx);
    await expectPostgresRefusal(link('related', s.first, s.second), { code: unique, constraint: 'links_pair_unique' });

    await link('blocks', s.first, s.second);
    await expectPostgresRefusal(link('blocks', s.second, s.first), pairIdx);
    await expectPostgresRefusal(link('blocks', s.first, s.second), { code: unique, constraint: 'links_pair_unique' });

    await expectPostgresRefusal(link('related', s.first, s.first), { code: check, constraint: 'links_distinct_check' });
    await expectPostgresRefusal(link('blocks', s.second, s.second), { code: check, constraint: 'links_distinct_check' });

    expect(await db().select().from(links).where(eq(links.fromItemId, s.first))).toHaveLength(2);
    const other = await fresh();
    await expect(link('related', other.first, other.second)).resolves.toBeDefined();
  });

  it('[db:unique-link-pair] the pair rule applies only to manual links: an extracted or inferred link on the same pair gets in, but does not repeat the same category', async () => {
    const s = await fresh();
    const base = { workspaceId: s.workspaceId, kind: 'related', fromItemId: s.first, toItemId: s.second } as const;
    await createLink(db(), { ...base, authorActorId: s.authorActorId });

    await createLink(db(), { ...base, category: 'extracted' });
    await createLink(db(), { ...base, category: 'inferred' });
    await createLink(db(), { ...base, category: 'extracted', fromItemId: s.second, toItemId: s.first });
    await expectPostgresRefusal(createLink(db(), { ...base, category: 'extracted' }), { code: unique, constraint: 'links_pair_unique' });
    await expectPostgresRefusal(createLink(db(), { ...base, category: 'inferred' }), { code: unique, constraint: 'links_pair_unique' });
  });

  it('[db:link-provenance] a manual link without an author, an extracted or inferred link without provenance, and a manual mentions link are refused', async () => {
    const s = await fresh();
    const base = { workspaceId: s.workspaceId, fromItemId: s.first, toItemId: s.second, kind: 'related' } as const;
    const insert = (values: Omit<typeof links.$inferInsert, 'workspaceId' | 'fromItemId' | 'toItemId' | 'kind'>) =>
      db().insert(links).values({ ...base, ...values });

    await expectPostgresRefusal(insert({ category: 'manual' }), provenance);
    await expectPostgresRefusal(insert({ category: 'manual', authorActorId: s.authorActorId, confidence: 0.5 }), provenance);
    await expectPostgresRefusal(insert({ category: 'manual', authorActorId: s.authorActorId, model: 'model' }), provenance);

    const extracted = { category: 'extracted', transformVersion: 'v1', traceId: trace, sourceRevision: 1 } as const;
    await expectPostgresRefusal(insert({ category: 'extracted' }), provenance);
    await expectPostgresRefusal(insert({ ...extracted, transformVersion: undefined }), provenance);
    await expectPostgresRefusal(insert({ ...extracted, traceId: undefined }), provenance);
    await expectPostgresRefusal(insert({ ...extracted, sourceRevision: undefined }), provenance);

    const inferred = { category: 'inferred', model: 'model', confidence: 0.9, transformVersion: 'v1', traceId: trace } as const;
    await expectPostgresRefusal(insert({ category: 'inferred' }), provenance);
    await expectPostgresRefusal(insert({ ...inferred, model: undefined }), provenance);
    await expectPostgresRefusal(insert({ ...inferred, confidence: undefined }), provenance);
    await expectPostgresRefusal(insert({ ...inferred, transformVersion: undefined }), provenance);
    await expectPostgresRefusal(insert({ ...inferred, traceId: undefined }), provenance);

    await expectPostgresRefusal(
      createLink(db(), { ...base, kind: 'mentions', authorActorId: s.authorActorId }),
      { code: check, constraint: 'links_mentions_check' },
    );

    await expect(insert(extracted)).resolves.toBeDefined();
    await expect(insert(inferred)).resolves.toBeDefined();
    await expect(createLink(db(), { ...base, kind: 'mentions', category: 'extracted' })).resolves.toBeDefined();
  });

  it('the confidence is between 0 and 1, the trace id is 32 hex characters, and the source revision is 1 or more', async () => {
    const s = await fresh();
    const base = { workspaceId: s.workspaceId, fromItemId: s.first, toItemId: s.second, category: 'inferred' } as const;
    await expectPostgresRefusal(createLink(db(), { ...base, confidence: 1.1 }), { code: check, constraint: 'links_confidence_check' });
    await expectPostgresRefusal(createLink(db(), { ...base, confidence: -0.1 }), { code: check, constraint: 'links_confidence_check' });
    await expectPostgresRefusal(createLink(db(), { ...base, traceId: 'ABCDEF0123456789ABCDEF0123456789' }), {
      code: check,
      constraint: 'links_trace_check',
    });
    await expectPostgresRefusal(createLink(db(), { ...base, category: 'extracted', sourceRevision: 0 }), {
      code: check,
      constraint: 'links_source_revision_check',
    });
    await expect(createLink(db(), { ...base, confidence: 1 })).resolves.toBeDefined();
    await expect(createLink(db(), { ...base, kind: 'blocks', confidence: 0 })).resolves.toBeDefined();
  });
});
