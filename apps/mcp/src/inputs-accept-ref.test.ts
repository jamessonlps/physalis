import { DocId, DocIdOrRef, DocRef, FileIdOrRef, ItemIdOrRef, TaskId, TaskIdOrRef, TaskRef } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOOLS } from './tools/index.ts';

type Json = { readonly [key: string]: unknown };

const FIELD_NAME = /^(?:task|doc|file)Ids?$|(?:Task|Doc|File)Ids?$/;
const SAMPLE_REF = { task: 'TASK-1', doc: 'DOC-1', file: 'FILE-1' } as const;
const SCHEMA_FOR = { task: 'TaskIdOrRef', doc: 'DocIdOrRef', file: 'a string with a pattern that accepts FILE-1' } as const;

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kindOf(name: string): keyof typeof SAMPLE_REF {
  const lower = name.toLowerCase();
  if (lower.includes('task')) return 'task';
  return lower.includes('doc') ? 'doc' : 'file';
}

function inner(schema: Json, root: Json): Json[] {
  const found: Json[] = [];
  const ref = schema['$ref'];
  if (typeof ref === 'string' && ref.startsWith('#/')) {
    let target: unknown = root;
    for (const key of ref.slice(2).split('/')) target = isJson(target) ? target[key] : undefined;
    if (isJson(target)) found.push(target);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const branches = schema[key];
    if (Array.isArray(branches)) found.push(...branches.filter((branch): branch is Json => isJson(branch) && branch['type'] !== 'null'));
  }
  const items = schema['items'];
  if (isJson(items)) found.push(items);
  if (Array.isArray(items)) found.push(...items.filter(isJson));
  return found;
}

function stringBranches(schema: Json, root: Json, seen: Set<Json> = new Set()): Json[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const own = schema['type'] === 'string' ? [schema] : [];
  return [...own, ...inner(schema, root).flatMap((child) => stringBranches(child, root, seen))];
}

interface Field {
  readonly path: string;
  readonly name: string;
  readonly schema: Json;
}

function fieldsNamed(root: Json, picks: (name: string) => boolean): Field[] {
  const fields: Field[] = [];
  const seen = new Set<Json>();
  const visit = (schema: Json, path: string): void => {
    if (seen.has(schema)) return;
    seen.add(schema);
    const properties = schema['properties'];
    if (isJson(properties)) {
      for (const [name, property] of Object.entries(properties)) {
        if (!isJson(property)) continue;
        const where = path === '' ? name : `${path}.${name}`;
        if (picks(name)) fields.push({ path: where, name, schema: property });
        visit(property, where);
      }
    }
    const additional = schema['additionalProperties'];
    if (isJson(additional)) visit(additional, `${path}.*`);
    for (const child of inner(schema, root)) visit(child, path);
  };
  visit(root, '');
  return fields;
}

export function idFieldsOf(root: Json): Field[] {
  return fieldsNamed(root, (name) => FIELD_NAME.test(name));
}

export function refViolations(tool: string, input: Json): string[] {
  return idFieldsOf(input).flatMap(({ path, name, schema }) => {
    const kind = kindOf(name);
    const branches = stringBranches(schema, input);
    const accepts = (branch: Json): boolean => typeof branch['pattern'] === 'string' && new RegExp(branch['pattern']).test(SAMPLE_REF[kind]);
    const uuidOnly = branches.some((branch) => branch['format'] === 'uuid' && !accepts(branch));
    if (branches.some(accepts) && !uuidOnly) return [];
    return [`${tool}: the field ${path} asks only for the id (UUID) of a ${kind}; it must accept the ref (${SAMPLE_REF[kind]}) in the same field: use ${SCHEMA_FOR[kind]} in the schema`];
  });
}

function inputOf(schema: z.ZodType): Json {
  return z.toJSONSchema(schema, { io: 'input' });
}

describe('[mcp:inputs-accept-ref] no tool asks only for the UUID of a task, a doc or a file', () => {
  it('[mcp:inputs-accept-ref] every field that names a task or a doc in the tools accepts the ref, and the six fields expected ones are among them', () => {
    const fields = TOOLS.flatMap((tool) => idFieldsOf(tool.inputSchema).map(({ path }) => `${tool.name}.${path}`));
    expect(fields).toEqual(
      expect.arrayContaining(['update_task.taskId', 'add_comment.taskId', 'propose_plan.taskIds', 'create_task.parentTaskId', 'move_doc.beforeDocId', 'move_doc.afterDocId']),
    );
    expect(TOOLS.flatMap((tool) => refViolations(tool.name, tool.inputSchema))).toEqual([]);
  });

  it('[mcp:inputs-accept-ref] a field with only the UUID is reported, with the tool, the path and what to do', () => {
    expect(refViolations('t', inputOf(z.object({ taskId: TaskId })))).toEqual([expect.stringContaining('t: the field taskId asks only for the id (UUID) of a task')]);
    expect(refViolations('t', inputOf(z.object({ taskId: TaskId }))).join()).toContain('use TaskIdOrRef');
    expect(refViolations('d', inputOf(z.object({ beforeDocId: DocId }))).join()).toContain('use DocIdOrRef');
  });

  it('[mcp:inputs-accept-ref] it sees the UUID-only branch inside a nullable (anyOf), in the item of an array and in a nested object', () => {
    expect(refViolations('t', inputOf(z.object({ parentTaskId: TaskId.nullable() })))).toHaveLength(1);
    expect(refViolations('t', inputOf(z.object({ parentTaskId: TaskId.nullish() })))).toHaveLength(1);
    expect(refViolations('t', inputOf(z.object({ taskIds: z.array(TaskId) })))).toEqual([expect.stringContaining('taskIds')]);
    expect(refViolations('t', inputOf(z.object({ plan: z.object({ items: z.array(z.object({ beforeDocId: DocId.nullable() })) }) })))).toEqual([
      expect.stringContaining('plan.items.beforeDocId'),
    ]);
  });

  it('[mcp:inputs-accept-ref] the schemas that accept the ref pass, also nullable, optional and in an array', () => {
    const input = inputOf(
      z.object({
        taskId: TaskIdOrRef,
        parentTaskId: TaskIdOrRef.nullish(),
        taskIds: z.array(TaskIdOrRef),
        beforeDocId: DocIdOrRef.nullable().optional(),
        fileId: z.string().regex(/^(?:FILE-[1-9][0-9]*|[0-9a-f-]{36})$/),
      }),
    );
    expect(idFieldsOf(input).map((field) => field.path)).toEqual(['taskId', 'parentTaskId', 'taskIds', 'beforeDocId', 'fileId']);
    expect(refViolations('t', input)).toEqual([]);
  });

  it('[mcp:inputs-accept-ref] a field of the wrong kind of ref is reported (a DOC ref in a task field) and names that are not ids are not looked at', () => {
    expect(refViolations('t', inputOf(z.object({ taskId: DocIdOrRef })))).toHaveLength(1);
    expect(idFieldsOf(inputOf(z.object({ id: TaskId, listId: z.uuid(), planId: z.uuid(), ref: z.string() })))).toEqual([]);
  });

  it('[mcp:inputs-accept-ref] it ends on a recursive schema, and still sees the field inside it', () => {
    interface Node {
      readonly taskId: string;
      readonly children?: readonly Node[] | undefined;
    }
    const node: z.ZodType<Node> = z.object({ taskId: TaskId, children: z.lazy(() => z.array(node)).optional() });
    const input = inputOf(z.object({ tree: node }));
    expect(JSON.stringify(input)).toContain('$ref');
    expect(refViolations('t', input)).toHaveLength(1);
    const ok: z.ZodType<Node> = z.object({ taskId: TaskIdOrRef, children: z.lazy(() => z.array(ok)).optional() });
    expect(refViolations('t', inputOf(z.object({ tree: ok })))).toEqual([]);
  });

  it('[mcp:inputs-accept-ref] a schema with no id field finds nothing (the guard that finds nothing is broken, so the test above names the six)', () => {
    expect(idFieldsOf(inputOf(z.object({ title: z.string() })))).toEqual([]);
  });
});

const UUID_SAMPLE = '019a0000-0000-7000-8000-000000001100';
const REF_FIELD_NAME = /^(?:ref|doc|\w+Refs?)$/;
const REF_SAMPLES = ['TASK-1', 'DOC-1', 'FILE-1'] as const;
function refsExpectedBy(name: string): readonly string[] {
  if (name === 'doc') return ['DOC-1'];
  if (name === 'fileRef') return ['FILE-1'];
  return REF_SAMPLES;
}

export function refFieldsOf(root: Json, named: readonly string[] = []): Field[] {
  return fieldsNamed(root, (name) => REF_FIELD_NAME.test(name) || named.includes(name));
}

export function idViolations(tool: string, input: Json, named: readonly string[] = []): string[] {
  return refFieldsOf(input, named).flatMap(({ path, name, schema }) => {
    const expected = refsExpectedBy(name);
    const accepts = (branch: Json): boolean => {
      if (typeof branch['pattern'] !== 'string') return false;
      const pattern = new RegExp(branch['pattern']);
      return pattern.test(UUID_SAMPLE) && expected.some((ref) => pattern.test(ref));
    };
    if (stringBranches(schema, input).some(accepts)) return [];
    return [
      `${tool}: the field ${path} does not accept both the id (UUID) and the ref (${expected.join(' or ')}) in a string with a pattern: use TaskIdOrRef, DocIdOrRef, ItemIdOrRef or FileIdOrRef`,
    ];
  });
}

const GET_ITEM_ID = 'id';
const REF_FIELDS_MIN = 32;

describe('[mcp:ref-fields-accept-id] no tool asks only for the ref of a task, a doc or a file', () => {
  it('[mcp:ref-fields-accept-id] every field of ref of the tools accepts the id and the ref, and the guard finds at least the 32 expected ones', () => {
    const found = TOOLS.flatMap((tool) => refFieldsOf(tool.inputSchema, tool.name === 'get_item' ? [GET_ITEM_ID] : []).map(({ path }) => `${tool.name}.${path}`));
    expect(found.length).toBeGreaterThanOrEqual(REF_FIELDS_MIN);
    expect(found).toEqual(
      expect.arrayContaining([
        'list_comments.ref', 'get_task_activity.ref', 'set_task_parent.parentRef', 'link_tasks.otherRef', 'archive_doc.ref', 'restore_doc_from_trash.ref',
        'get_item.ref', 'get_item.id', 'get_context.ref', 'record_import_note.ref', 'attach_file.ref', 'attach_file.fileRef', 'begin_upload.ref', 'begin_download.fileRef', 'read_attachment.fileRef',
        'append_to_doc.doc', 'edit_doc.doc', 'rename_doc.doc', 'move_doc.doc', 'list_doc_versions.doc', 'get_doc_version.doc',
      ]),
    );
    expect(TOOLS.flatMap((tool) => idViolations(tool.name, tool.inputSchema, tool.name === 'get_item' ? [GET_ITEM_ID] : []))).toEqual([]);
  });

  it('[mcp:ref-fields-accept-id] a field with only the ref is reported, with the tool, the path and what to do', () => {
    const violations = idViolations('t', inputOf(z.object({ ref: z.string().regex(/^TASK-[1-9][0-9]*$/) })));
    expect(violations).toEqual([expect.stringContaining('t: the field ref does not accept both the id (UUID) and the ref')]);
    expect(violations.join()).toContain('use TaskIdOrRef, DocIdOrRef, ItemIdOrRef or FileIdOrRef');
    expect(idViolations('t', inputOf(z.object({ ref: TaskRef })))).toHaveLength(1);
  });

  it('[mcp:ref-fields-accept-id] it sees the ref-only branch inside a nullable (anyOf), in a union of two refs and in an array', () => {
    expect(idViolations('t', inputOf(z.object({ parentRef: TaskRef.nullable() })))).toHaveLength(1);
    expect(idViolations('t', inputOf(z.object({ ref: z.union([TaskRef, DocRef]) })))).toHaveLength(1);
    expect(idViolations('t', inputOf(z.object({ taskRefs: z.array(TaskRef) })))).toEqual([expect.stringContaining('taskRefs')]);
  });

  it('[mcp:ref-fields-accept-id] a doc field with no pattern is reported: the client cannot see the format', () => {
    expect(idViolations('t', inputOf(z.object({ doc: z.string().min(1) })))).toEqual([expect.stringContaining('t: the field doc')]);
  });

  it('[mcp:ref-fields-accept-id] the schemas that accept the id and the ref pass, also nullable, optional and in an array, and a named field is looked at', () => {
    const input = inputOf(
      z.object({
        ref: ItemIdOrRef,
        parentRef: TaskIdOrRef.nullable(),
        otherRef: TaskIdOrRef,
        fileRef: FileIdOrRef,
        doc: DocIdOrRef,
        taskRefs: z.array(TaskIdOrRef),
        tail: ItemIdOrRef.nullish().describe('named'),
      }),
    );
    expect(refFieldsOf(input).map((field) => field.path)).toEqual(['ref', 'parentRef', 'otherRef', 'fileRef', 'doc', 'taskRefs']);
    expect(idViolations('t', input)).toEqual([]);
    expect(idViolations('t', inputOf(z.object({ id: TaskRef })), ['id'])).toHaveLength(1);
    expect(idViolations('t', inputOf(z.object({ id: TaskRef })))).toEqual([]);
    expect(idViolations('t', inputOf(z.object({ fileRef: TaskIdOrRef })))).toHaveLength(1);
    expect(idViolations('t', inputOf(z.object({ doc: TaskIdOrRef })))).toHaveLength(1);
  });

  it('[mcp:ref-fields-accept-id] a schema with no ref field finds nothing', () => {
    expect(refFieldsOf(inputOf(z.object({ title: z.string(), listId: z.uuid() })))).toEqual([]);
  });
});
